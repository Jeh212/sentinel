/** @jsxImportSource @opentui/react */
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import type { Host } from "../../src/config/schema.ts";
import { parseSample } from "../../src/metrics/metrics.ts";
import type { HostSession } from "../../src/session.ts";
import { SshError } from "../../src/ssh/errors.ts";
import { App, type Services } from "../../src/tui/app.tsx";
import type { PowerServices } from "../../src/tui/power.tsx";

const host: Host = { alias: "homelab", destination: { type: "config", name: "homelab" } };
let setup: Awaited<ReturnType<typeof testRender>> | undefined;
afterEach(async () => {
  await act(async () => setup?.renderer.destroy());
});

function fake(overrides: Partial<HostSession> = {}) {
  const calls: string[] = [];
  const session: HostSession = {
    connect: async () => {},
    connectInteractive: async () => void calls.push("interactive"),
    sample: async () => parseSample("@hostname\nbox\n"),
    containers: async () => [{ id: "a".repeat(64), name: "api", state: "running", health: null }],
    stats: async () => new Map(),
    act: async (action) => void calls.push(action),
    logs: async (_id, onLine) => onLine("hello from api"),
    close: async () => void calls.push("close"),
    ...overrides,
  };
  return { session, calls };
}

const noPower: PowerServices = {
  current: () => host,
  report: async () => ({
    reachability: "reachable", lastConnected: null, uptimeSeconds: 60, strategy: "direct", onNetwork: true,
    relay: null, capabilities: { shutdown: "challenge", restart: "yes", suspend: "no" }, checks: [],
  }),
  on: async () => ({ phase: "completed", message: "on" }),
  run: async () => ({ phase: "completed", message: "done" }),
  setup: async () => {},
  doctor: async () => {},
};

async function start(session: HostSession, removed: string[] = [], power = noPower) {
  const services: Services = {
    loadHosts: () => [host],
    removeHost: (alias) => void removed.push(alias),
    addHost: async () => {},
    wake: async () => {
      removed.push("woke");
      return "Wake signal sent";
    },
    power,
    openSession: () => session,
    handOver: (run) => run(),
    quit: () => {},
  };
  setup = await testRender(<App services={services} intervals={{ sample: 20, stats: 20 }} />, { width: 100, height: 30 });
  await setup.renderOnce();
}

async function until(text: string) {
  const end = Date.now() + 3000;
  let frame = "";
  while (Date.now() < end) {
    await act(async () => {
      await Bun.sleep(10);
    });
    await setup!.renderOnce();
    frame = setup!.captureCharFrame();
    if (frame.includes(text)) return frame;
  }
  throw new Error(`"${text}" not shown:\n${frame}`);
}

async function press(key: string) {
  await act(async () => {
    if (key === "enter") setup!.mockInput.pressEnter();
    else if (key === "escape") setup!.mockInput.pressEscape();
    else setup!.mockInput.pressKey(key);
    await Bun.sleep(60); // a lone escape byte is only decided after a short wait
  });
}

test("stop needs an explicit yes", async () => {
  const { session, calls } = fake();
  await start(session);
  await press("enter");
  await until("connected");
  await until("box");
  await press("2");
  await until("api");
  await press("x");
  await until('stop container "api" on homelab? [y/N]');
  await press("n");
  await until("Cancelled.");
  expect(calls).toEqual([]);
  await press("r");
  await press("enter");
  expect(calls).toEqual([]);
  await press("x");
  await press("y");
  await until("stop api: done");
  expect(calls).toEqual(["stop"]);
});

test("start needs no confirmation; logs open and close", async () => {
  const { session, calls } = fake();
  await start(session);
  await press("enter");
  await press("2");
  await until("api");
  await press("s");
  await until("start api: done");
  await press("enter");
  await until("hello from api");
  await press("escape");
  await until("[2] Containers");
  await press("escape");
  await until("DESTINATION");
  expect(calls).toEqual(["start", "close"]);
});

test("a drop keeps old data, blocks actions and reconnects", async () => {
  let down = false;
  const { session, calls } = fake({
    sample: async () => {
      if (down) throw new SshError("unreachable", "connection lost");
      return parseSample("@hostname\nbox\n");
    },
  });
  await start(session);
  await press("enter");
  await until("box");
  down = true;
  const frame = await until("Old data");
  expect(frame).toContain("unreachable");
  expect(frame).toContain("box");
  await press("2");
  await press("x");
  await until("stop is blocked");
  expect(calls).toEqual([]);
  down = false;
  await until("● connected");
}, 15_000);

test("an interrupted action is reported as unknown", async () => {
  const { session } = fake({
    act: async () => {
      throw new SshError("unreachable", "broken pipe");
    },
  });
  await start(session);
  await press("enter");
  await press("2");
  await until("api");
  await press("s");
  await until("result unknown");
});

test("a changed host key is shown and never handed to ssh", async () => {
  const { session, calls } = fake({
    connect: async () => {
      throw new SshError("host-key-changed", "Host key verification failed.");
    },
  });
  await start(session);
  await press("enter");
  await until("HOST KEY CHANGED");
  expect(calls).toEqual([]);
});

test("asks ssh for credentials once, and a cancel stays on screen", async () => {
  let asked = 0;
  const { session } = fake({
    connect: async () => {
      throw new SshError("auth", "Permission denied");
    },
    connectInteractive: async () => {
      asked++;
      throw new SshError("auth", "cancelled");
    },
  });
  await start(session);
  await press("enter");
  await until("authentication failed");
  expect(asked).toBe(1);
  await press("c");
  await until("authentication failed");
  expect(asked).toBe(2);
});

test("removing a host needs a yes; filter and wake work", async () => {
  const removed: string[] = [];
  await start(fake().session, removed);
  await press("d");
  await until("The machine is not touched");
  await press("n");
  expect(removed).toEqual([]);
  await press("/");
  await press("z");
  await until("filter: z");
  expect(setup!.captureCharFrame()).not.toContain("> homelab");
  await press("escape");
  await until("> homelab");
  await press("w");
  await until("Wake signal sent");
  await press("d");
  await press("y");
  await until("Removed homelab");
  expect(removed).toEqual(["woke", "homelab"]);
});

test("power operations need a yes, show progress and can be cancelled", async () => {
  const ran: string[] = [];
  let cancelled = false;
  const power: PowerServices = {
    ...noPower,
    run: async (_host, operation, { onProgress, signal }) => {
      ran.push(operation);
      onProgress?.("shutting down", "Request sent");
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()));
      cancelled = true;
      return { phase: "cancelled", message: "Cancelled." };
    },
  };
  await start(fake().session, [], power);
  await press("enter");
  await press("3");
  await until("unavailable on this host");
  await press("z");
  await until("does not support");
  await press("p");
  await until('Shut down "homelab"?');
  await press("n");
  expect(ran).toEqual([]);
  await press("p");
  await press("y");
  const spinning = await until("Request sent");
  expect(spinning).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] shutting down/);
  await act(async () => void (await Bun.sleep(150)));
  await setup!.renderOnce();
  expect(setup!.captureCharFrame()).not.toBe(spinning); // it moves
  // Nothing else starts while one is running, and keys do not leave the screen.
  await press("r");
  await press("q");
  expect(ran).toEqual(["shutdown"]);
  await press("escape");
  await until("Cancelled.");
  expect(cancelled).toBe(true);
  await press("escape");
  await until("DESTINATION");
});

test("power actions can be picked from the list, with No as the default answer", async () => {
  const ran: string[] = [];
  await start(fake().session, [], {
    ...noPower,
    run: async (_host, operation) => {
      ran.push(operation);
      return { phase: "completed", message: "done" };
    },
  });
  await press("enter");
  await press("3");
  await until("> o  Power on");
  await press("j");
  await until("> p  Shut down");
  await press("enter");
  await until("> No");
  await press("enter");
  expect(ran).toEqual([]);
  await press("enter");
  await press("l");
  await until("> Yes");
  await press("enter");
  await until("completed: done");
  expect(ran).toEqual(["shutdown"]);
});

test.each(["enter", "o"])("a host that does not answer can be powered on with %s", async (key) => {
  let woke = 0;
  const { session } = fake({
    connect: async () => {
      throw new SshError("unreachable", "timed out");
    },
  });
  const awake: Host = { ...host, wake: { mac: "aa:bb:cc:dd:ee:ff", broadcast: "192.168.1.255", port: 9 } };
  await start(session, [], {
    ...noPower,
    current: () => awake,
    on: async (_host, { onProgress }) => {
      woke++;
      onProgress?.("waiting for boot", "Signal sent");
      return { phase: "completed", message: "homelab is reachable" };
    },
  });
  await press("enter");
  const frame = await until("It may be powered off");
  expect(frame).toContain("Power on homelab");
  expect(frame).not.toContain("Waiting for the first reading");
  await press(key);
  await until("completed: homelab is reachable");
  expect(woke).toBe(1);
});
