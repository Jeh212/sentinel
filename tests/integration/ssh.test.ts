// Run through tests/integration/run.sh, which provides the disposable host.
import { afterAll, describe, expect, test } from "bun:test";
import { SshHostSession } from "../../src/session.ts";
import { Connection } from "../../src/ssh/connection.ts";

const config = process.env.SENTINEL_IT_SSH_CONFIG;
const container = process.env.SENTINEL_IT_CONTAINER;
if (config) process.env.SENTINEL_SSH_CONFIG = config;

const connections: Connection[] = [];
const connection = (name: string) => {
  const created = new Connection({ type: "config", name }, config);
  connections.push(created);
  return created;
};
afterAll(async () => {
  await Promise.all(connections.map((c) => c.close()));
});

describe.skipIf(!config)("connection", () => {
  test("connects, reuses the connection and returns remote exit codes", async () => {
    const box = connection("box");
    await box.connect();
    await box.connect();
    expect((await box.exec("echo hi")).stdout).toBe("hi\n");
    expect((await box.exec("exit 3")).code).toBe(3);
  });

  test.each([
    ["box-unknown", "host-key-unknown"],
    ["box-changed", "host-key-changed"],
    ["box-denied", "auth"],
  ])("%s fails as %s", async (name, kind) => {
    await expect(connection(name).connect()).rejects.toMatchObject({ kind });
  });

  // Needs a throwaway container that can be paused to simulate a network drop.
  test.skipIf(!container)("a silent network drop is reported as unreachable", async () => {
    const box = connection("box");
    await box.connect();
    Bun.spawnSync(["docker", "pause", container!]);
    try {
      await expect(box.exec("echo hi")).rejects.toMatchObject({ kind: "unreachable" });
    } finally {
      Bun.spawnSync(["docker", "unpause", container!]);
    }
  });
});

describe.skipIf(!config || !container)("monitoring and Docker", () => {
  const session = () => new SshHostSession({ alias: "box", destination: { type: "config", name: "box" } });

  test("reads metrics", async () => {
    const box = session();
    await box.connect();
    const sample = await box.sample();
    for (const [name, value] of Object.entries(sample)) expect([name, value]).not.toEqual([name, null]);
    await box.close();
  });

  test("lists, stops, starts, restarts and follows the test container", async () => {
    const box = session();
    await box.connect();
    const find = async () => (await box.containers()).find((c) => c.name === "sentinel-test")!;
    const { id } = await find();
    await box.act("stop", id);
    expect((await find()).state).toBe("exited");
    await box.act("start", id);
    expect((await find()).state).toBe("running");
    await box.act("restart", id);
    expect((await box.stats()).get(id)).toBeDefined();

    const lines: string[] = [];
    const abort = new AbortController();
    const following = box.logs(id, (line) => lines.push(line), abort.signal);
    await Bun.sleep(1500);
    abort.abort();
    await following;
    expect(lines).toContain("ready");
    // No `docker logs` is left behind on the host.
    await Bun.sleep(7000);
    const probe = connection("box");
    expect((await probe.exec("pgrep -fc '^docker logs' || true")).stdout.trim()).toBe("0");
    await box.close();
  });
});
