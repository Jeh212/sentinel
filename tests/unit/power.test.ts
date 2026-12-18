// Simulated hosts only: nothing here touches a network or a real machine.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configSchema, type Host } from "../../src/config/schema.ts";
import { ConfigError, addHost, loadConfig, removeHost } from "../../src/config/store.ts";
import {
  CAPABILITY_SCRIPT, RELAY_SCRIPT, parseCapabilities, parseInterfaces, polkitRule, relayCommand, wakeSetup,
} from "../../src/power/linux.ts";
import { lastConnected, lockHost, recordConnected } from "../../src/power/local-state.ts";
import { powerOn, powerOperation, type Dependencies, type Remote } from "../../src/power/operations.ts";
import { magicPacket, onNetwork } from "../../src/power/wake.ts";
import { SshError, type FailureKind } from "../../src/ssh/errors.ts";

const wake = { mac: "aa:bb:cc:dd:ee:ff", broadcast: "192.168.1.255", port: 9 };
const host: Host = { alias: "box", destination: { type: "config", name: "box" }, wake };
const pi: Host = { alias: "pi", destination: { type: "config", name: "pi" } };
const relayed: Host = { ...host, wake: { ...wake, relay: "pi" } };

type Simulation = {
  /** What a connection attempt to each host does, in order; the last one repeats. */
  target?: (FailureKind | "ok")[];
  relay?: (FailureKind | "ok")[];
  capability?: "yes" | "challenge" | "no";
  local?: boolean;
  bootIds?: string[];
  operationExit?: number;
  sudoExit?: number;
  locked?: boolean;
};

function simulate(simulation: Simulation = {}) {
  const log: string[] = [];
  const queues: Record<string, (FailureKind | "ok")[]> = {
    box: [...(simulation.target ?? ["ok"])],
    pi: [...(simulation.relay ?? ["ok"])],
  };
  const bootIds = [...(simulation.bootIds ?? ["one", "two"])];
  let clock = 0;
  const remote = (h: Host): Remote => ({
    connect: async () => {
      const queue = queues[h.alias]!;
      const next = queue.length > 1 ? queue.shift()! : queue[0]!;
      if (next !== "ok") throw new SshError(next, next);
    },
    connectInteractive: async () => void log.push(`interactive ${h.alias}`),
    close: async () => {},
    runInteractive: async (command) => {
      log.push(`tty ${h.alias}: ${command}`);
      return simulation.sudoExit ?? 0;
    },
    exec: async (command) => {
      const ok = { code: 0, stdout: "", stderr: "" };
      if (command === "sh -s") {
        const c = simulation.capability ?? "yes";
        return { ...ok, stdout: ["CanPowerOff", "CanReboot", "CanSuspend"].map((m) => `${m} s "${c}"`).join("\n") };
      }
      if (command.startsWith("cat /proc/sys/kernel/random")) {
        return { ...ok, stdout: (bootIds.length > 1 ? bootIds.shift()! : bootIds[0]!) + "\n" };
      }
      log.push(`exec ${h.alias}: ${command}`);
      return { ...ok, code: simulation.operationExit ?? 0, stderr: simulation.operationExit ? "Access denied" : "" };
    },
  });
  const deps: Dependencies = {
    remote,
    send: async () => void log.push("send"),
    onNetwork: () => simulation.local ?? true,
    handOver: (run) => run(),
    connected: (alias) => log.push(`connected ${alias}`),
    lock: () => (simulation.locked ? null : () => void log.push("released")),
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      clock += ms;
    },
    now: () => clock,
  };
  return { deps, log };
}

describe("wake", () => {
  test("sends directly and waits until SSH answers", async () => {
    const { deps, log } = simulate({ target: ["unreachable", "unreachable", "ok"] });
    expect((await powerOn(deps, host, [host])).phase).toBe("completed");
    expect(log).toEqual(["send", "connected box", "released"]);
  });

  test("sends nothing when the host already answers", async () => {
    const { deps, log } = simulate();
    expect((await powerOn(deps, host, [host])).message).toContain("already answers");
    expect(log).not.toContain("send");
  });

  test("times out, resending, and never claims the host is off", async () => {
    const { deps, log } = simulate({ target: ["unreachable"] });
    const result = await powerOn(deps, host, [host]);
    expect(result.phase).toBe("timed out");
    expect(result.message).toContain("cannot tell");
    expect(log.filter((line) => line === "send").length).toBeGreaterThan(3);
  });

  test("uses the relay when this computer is on another network", async () => {
    const { deps, log } = simulate({ target: ["unreachable", "ok"], local: false });
    expect((await powerOn(deps, relayed, [relayed, pi])).phase).toBe("completed");
    expect(log).toContain(`exec pi: ${relayCommand(relayed.wake!)}`);
    expect(log).not.toContain("send");
  });

  test("an unavailable relay fails away from home", async () => {
    const { deps } = simulate({ target: ["unreachable"], relay: ["unreachable"], local: false });
    const result = await powerOn(deps, relayed, [relayed, pi]);
    expect(result.phase).toBe("failed");
    expect(result.message).toContain("relay pi unavailable");
  });

  test("an authentication failure means the host is on", async () => {
    const { deps, log } = simulate({ target: ["auth"] });
    expect((await powerOn(deps, host, [host])).message).toContain("is on, but: authentication failed");
    expect(log).not.toContain("send");
  });

  test("says why nothing happens when another operation holds the host", async () => {
    const { deps } = simulate({ locked: true });
    const said: string[] = [];
    await powerOn(deps, host, [host], { onProgress: (_phase, message) => said.push(message) });
    expect(said.join()).toContain("another power operation");
  });

  test("can be cancelled while waiting", async () => {
    const { deps, log } = simulate({ target: ["unreachable"] });
    const controller = new AbortController();
    const result = await powerOn(deps, host, [host], {
      signal: controller.signal,
      onProgress: (phase) => phase === "waiting for boot" && controller.abort(),
    });
    expect(result.phase).toBe("cancelled");
    expect(log).toContain("released");
  });

  test("a host without wake details is reported", async () => {
    const { deps } = simulate({ target: ["unreachable"] });
    const bare: Host = { alias: "box", destination: host.destination };
    expect((await powerOn(deps, bare, [bare])).message).toContain("not set up");
  });
});

test("the relay script sends a magic packet", async () => {
  const received: Uint8Array[] = [];
  const socket = await Bun.udpSocket({ hostname: "127.0.0.1", socket: { data: (_s, data) => void received.push(data) } });
  const command = relayCommand({ ...wake, address: "127.0.0.1", port: socket.port });
  const child = Bun.spawn(["sh", "-c", command], { stdin: new TextEncoder().encode(RELAY_SCRIPT) });
  expect(await child.exited).toBe(0);
  await Bun.sleep(100);
  socket.close();
  expect(received.length).toBe(3);
  expect([...received[0]!]).toEqual([...magicPacket(wake.mac)]);
});

describe("power operations", () => {
  test("shutdown is complete only when the host stops answering", async () => {
    const { deps, log } = simulate({ target: ["ok", "ok", "unreachable"] });
    const result = await powerOperation(deps, host, "shutdown");
    expect(result.phase).toBe("completed");
    expect(result.message).toContain("cannot be confirmed");
    expect(log).toContain("exec box: systemctl poweroff");
  });

  test("a host that keeps answering times out", async () => {
    const { deps } = simulate();
    expect((await powerOperation(deps, host, "shutdown")).message).toContain("still answers");
  });

  test("restart is verified by a new boot id", async () => {
    const { deps } = simulate({ target: ["ok", "unreachable", "ok"] });
    expect((await powerOperation(deps, host, "restart")).message).toContain("restarted");
    const same = simulate({ bootIds: ["one"] });
    expect((await powerOperation(same.deps, host, "restart")).phase).toBe("timed out");
  });

  test("asks for sudo on the terminal when authorization is needed", async () => {
    const { deps, log } = simulate({ capability: "challenge", target: ["ok", "unreachable"] });
    expect((await powerOperation(deps, host, "shutdown")).phase).toBe("completed");
    expect(log).toContain("tty box: sudo systemctl poweroff");
  });

  test.each([
    [{ capability: "challenge", sudoExit: 1 }, "not authorized"],
    [{ capability: "yes", operationExit: 1 }, "Access denied"],
    [{ capability: "no" }, "does not support"],
    [{ target: ["auth"] }, "authentication failed"],
    [{ locked: true }, "another power operation"],
  ] as const)("fails safely: %o", async (simulation, message) => {
    const { deps } = simulate(simulation as unknown as Simulation);
    // Authentication that ssh cannot fix is what the prompt leaves behind.
    if ("target" in simulation) {
      const base = deps.remote;
      deps.remote = (h) => ({ ...base(h), connectInteractive: async () => { throw new SshError("auth", "cancelled"); } });
    }
    const result = await powerOperation(deps, host, "shutdown");
    expect(result.phase).toBe("failed");
    expect(result.message).toContain(message);
  });

  test("an operation disabled in the configuration is never sent", async () => {
    const { deps, log } = simulate();
    const result = await powerOperation(deps, { ...host, power: { operations: ["restart"] } }, "shutdown");
    expect(result.phase).toBe("failed");
    expect(log.some((line) => line.startsWith("exec"))).toBe(false);
  });
});

describe("configuration", () => {
  const config = (hosts: unknown[]) => configSchema.safeParse({ schemaVersion: 2, hosts });

  test("rejects invalid relays and values", () => {
    expect(config([relayed, pi]).success).toBe(true);
    expect(config([relayed]).success).toBe(false);
    expect(config([{ ...host, wake: { ...wake, relay: "box" } }]).success).toBe(false);
    expect(config([relayed, { ...pi, destination: host.destination }]).success).toBe(false);
    expect(config([{ ...host, wake: { ...wake, broadcast: "1.2.3" } }]).success).toBe(false);
    expect(config([{ ...host, wake: { ...wake, address: "x'; reboot #" } }]).success).toBe(false);
  });

  test("migrates schema 1, keeping a copy, and protects a relay from removal", () => {
    const dir = mkdtempSync(join(tmpdir(), "sentinel-test-"));
    const path = join(dir, "config.json");
    const old = JSON.stringify({ schemaVersion: 1, hosts: [host] });
    writeFileSync(path, old);
    expect(loadConfig(path).hosts).toEqual([host]);
    addHost(pi, path);
    expect(readFileSync(`${path}.v1.bak`, "utf8")).toBe(old);
    expect(JSON.parse(readFileSync(path, "utf8")).schemaVersion).toBe(2);
    writeFileSync(path, JSON.stringify({ schemaVersion: 2, hosts: [relayed, pi] }));
    expect(() => removeHost("pi", path)).toThrow(ConfigError);
    rmSync(dir, { recursive: true });
  });

  test("locks a host once and takes over a dead owner's lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "sentinel-test-"));
    const release = lockHost("box", dir)!;
    expect(lockHost("box", dir)).toBeNull();
    release();
    writeFileSync(join(dir, "box.lock"), "999999999");
    expect(lockHost("box", dir)).not.toBeNull();
    recordConnected("box", dir);
    expect(lastConnected("box", dir)).toBeInstanceOf(Date);
    expect(lastConnected("other", dir)).toBeNull();
    rmSync(dir, { recursive: true });
  });
});

describe("linux", () => {
  test("reads capabilities and interfaces", () => {
    expect(parseCapabilities('CanPowerOff s "challenge"\nCanReboot s "yes"\nCanSuspend s "na"\n')).toEqual({
      shutdown: "challenge", restart: "yes", suspend: "no",
    });
    expect(CAPABILITY_SCRIPT).not.toContain("PowerOff ()");
    const info = parseInterfaces("if|eth0|aa:bb|192.168.1.255|enabled|yes\nif|$(x)|aa|||no\nmanager|networkd\nuser|me\n");
    expect(info.interfaces.map((i) => i.name)).toEqual(["eth0"]);
    expect(wakeSetup(info.manager, "eth0").command).toBeNull();
    expect(wakeSetup("NetworkManager", "eth0").command).toContain("wake-on-lan magic");
  });

  test("the permission rule covers one user and only power actions", () => {
    const rule = polkitRule("me");
    expect(rule).toContain('subject.user == "me"');
    expect(rule).not.toContain("ignore-inhibit");
    expect(() => polkitRule('a" || true || "')).toThrow();
  });

  test("detects the local network by broadcast address", () => {
    const interfaces = { en0: [{ family: "IPv4", address: "192.168.1.9", netmask: "255.255.255.0", internal: false }] } as never;
    expect(onNetwork("192.168.1.255", interfaces)).toBe(true);
    expect(onNetwork("192.168.2.255", interfaces)).toBe(false);
  });
});
