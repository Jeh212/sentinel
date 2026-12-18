import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aliasSchema, hostSchema, type Host } from "../../src/config/schema.ts";
import { ConfigError, addHost, configPath, loadConfig, removeHost } from "../../src/config/store.ts";
import { actionCommand, dockerFailure, parseContainers, parseStats } from "../../src/docker/docker.ts";
import { cpuPercent, parseSample } from "../../src/metrics/metrics.ts";
import { classify } from "../../src/ssh/errors.ts";
import { retryDelay } from "../../src/ssh/state.ts";
import { sanitize } from "../../src/text.ts";
import { magicPacket, parseDetected } from "../../src/power/wake.ts";

const host: Host = { alias: "homelab", destination: { type: "config", name: "homelab" } };

describe("configuration", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sentinel-test-"));
    path = join(dir, "sentinel", "config.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("path honours an absolute XDG_CONFIG_HOME only", () => {
    expect(configPath({ XDG_CONFIG_HOME: "/x", HOME: "/h" })).toBe("/x/sentinel/config.json");
    expect(configPath({ XDG_CONFIG_HOME: "rel", HOME: "/h" })).toBe("/h/.config/sentinel/config.json");
  });

  test("adds and removes hosts in an owner-only file", () => {
    expect(loadConfig(path).hosts).toEqual([]);
    addHost(host, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(loadConfig(path).hosts).toEqual([host]);
    expect(() => addHost(host, path)).toThrow("already exists");
    removeHost("homelab", path);
    expect(loadConfig(path).hosts).toEqual([]);
    expect(() => removeHost("homelab", path)).toThrow(ConfigError);
  });

  test.each([
    "{ not json",
    '{"schemaVersion":3,"hosts":[]}',
    '{"schemaVersion":1,"hosts":[{"alias":"a","destination":{"type":"config","name":"-oProxyCommand=x"}}]}',
    '{"schemaVersion":1,"hosts":[],"password":"secret"}',
  ])("never overwrites an invalid file: %s", (content) => {
    addHost(host, path);
    writeFileSync(path, content);
    expect(() => addHost({ ...host, alias: "other" }, path)).toThrow(ConfigError);
    expect(readFileSync(path, "utf8")).toBe(content);
  });

  test("validates aliases", () => {
    for (const alias of ["homelab", "pi-4", "2"]) expect(aliasSchema.safeParse(alias).success).toBe(true);
    for (const alias of ["Home", "-a", "a b", "hosts", "wake", ""]) expect(aliasSchema.safeParse(alias).success).toBe(false);
  });

  test("rejects destinations ssh could read as options", () => {
    const destination = { type: "address", user: "-l", host: "h" };
    expect(hostSchema.safeParse({ alias: "a", destination }).success).toBe(false);
  });
});

test("classifies ssh failures", () => {
  expect(classify("@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.")).toBe("host-key-changed");
  expect(classify("No ED25519 host key is known for x and you have requested strict checking.\nHost key verification failed.")).toBe("host-key-unknown");
  expect(classify("u@h: Permission denied (publickey,password).")).toBe("auth");
  expect(classify("ssh: Could not resolve hostname x")).toBe("unreachable");
  expect(classify("ssh: connect to host x port 22: Connection refused")).toBe("unreachable");
});

test("only network failures are retried, with a capped delay", () => {
  expect([0, 1, 2, 10].map((n) => retryDelay("unreachable", n))).toEqual([2000, 4000, 8000, 30000]);
  for (const state of ["auth", "host-key-changed", "host-key-unknown", "connected"] as const) {
    expect(retryDelay(state, 0)).toBeUndefined();
  }
});

const SAMPLE = `@stat
cpu  100 0 100 700 100 0 0 0 50 0
@load
0.08 0.12 0.18 1/500 1234
@mem
MemTotal:       16000000 kB
MemAvailable:   12000000 kB
SwapTotal:             0 kB
SwapFree:              0 kB
@uptime
2580.12 30000.00
@hostname
box
@os
Ubuntu 26.04 LTS
@df
Filesystem     Type 1024-blocks  Used Available Capacity Mounted on
/dev/sda2      ext4        1000   630       370      63% /
/dev/sdb1      ext4        1000   100       900      10% /mnt/my disk
`;

describe("metrics", () => {
  test("parses a sample", () => {
    const sample = parseSample(SAMPLE);
    expect(sample.cpu).toEqual({ total: 1000, idle: 800 });
    expect(sample.load).toEqual([0.08, 0.12, 0.18]);
    expect(sample.memory).toEqual({ used: 4000000 * 1024, total: 16000000 * 1024 });
    expect(sample.swap).toEqual({ used: 0, total: 0 });
    expect(sample.filesystems?.map((f) => [f.mount, f.percent])).toEqual([["/", 63], ["/mnt/my disk", 10]]);
    expect(sample.os).toBe("Ubuntu 26.04 LTS");
  });

  test("missing data is unavailable, never zero", () => {
    expect(Object.values(parseSample("@load\n")).every((value) => value === null)).toBe(true);
  });

  test("CPU needs two readings", () => {
    expect(cpuPercent(null, { total: 10, idle: 5 })).toBeNull();
    expect(cpuPercent({ total: 1000, idle: 800 }, { total: 1100, idle: 850 })).toBe(50);
  });
});

describe("docker", () => {
  const id = "a".repeat(64);
  test("parses containers and stats", () => {
    const rows = parseContainers(
      `{"ID":"${id}","Names":"api","State":"running","Status":"Up 2 hours (healthy)"}\nnoise\n` +
        `{"ID":"$(reboot)","Names":"bad","State":"running","Status":""}`,
    );
    expect(rows).toEqual([{ id, name: "api", state: "running", health: "healthy" }]);
    expect(parseStats(`{"ID":"${id}","CPUPerc":"1.20%","MemUsage":"310MiB / 15GiB"}`).get(id)).toEqual({ cpu: "1.20%", memory: "310MiB" });
    expect(parseStats(`{"ID":"${id}","CPUPerc":"--","MemUsage":"0B / 0B"}`).get(id)).toEqual({ cpu: "-", memory: "-" });
  });

  test("never puts an unchecked id in a command", () => {
    expect(actionCommand("stop", id)).toBe(`docker stop ${id}`);
    expect(() => actionCommand("stop", "x; reboot")).toThrow();
  });

  test("explains why Docker is unavailable", () => {
    expect(dockerFailure(127, "")).toContain("not installed");
    expect(dockerFailure(1, "permission denied while trying to connect to the Docker daemon socket")).toContain("docker group");
  });
});

test("remote text cannot drive the terminal", () => {
  expect(sanitize("\x1b[31mred\x1b[0m \x1b]52;c;aGk=\x07ok\r\x08\x9b2J‮")).toBe("red ok2J");
  expect(sanitize("\x1bP1;2|x\x1b\\a\x1bcb")).toBe("ab");
});

test("wake-on-LAN", () => {
  const packet = magicPacket("aa:bb:cc:dd:ee:ff");
  expect(packet.length).toBe(102);
  expect([...packet.slice(0, 8)]).toEqual([255, 255, 255, 255, 255, 255, 0xaa, 0xbb]);
  expect(parseDetected("aa:bb:cc:dd:ee:ff\n192.168.1.255\n")).toEqual({ mac: "aa:bb:cc:dd:ee:ff", broadcast: "192.168.1.255", port: 9 });
  expect(parseDetected("\n")).toBeNull();
});
