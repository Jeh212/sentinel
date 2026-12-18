/** @jsxImportSource @opentui/react */
// Renders the real interface with made-up data into docs/images/*.svg.
// Usage: bun run screenshots
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import type { Host } from "../src/config/schema.ts";
import { parseSample } from "../src/metrics/metrics.ts";
import type { HostSession } from "../src/session.ts";
import { SshError } from "../src/ssh/errors.ts";
import { App, type Services } from "../src/tui/app.tsx";
import { color } from "../src/tui/theme.ts";

const wake = { mac: "aa:bb:cc:dd:ee:ff", broadcast: "192.168.1.255", port: 9 };
const hosts: Host[] = [
  { alias: "homelab", destination: { type: "config", name: "homelab" }, wake },
  { alias: "raspberry-pi", destination: { type: "address", user: "pi", host: "192.168.1.20" } },
  { alias: "workstation", destination: { type: "config", name: "workstation" }, wake },
];

let jiffies = 0;
const sample = () => {
  jiffies += 1000;
  return parseSample(`@stat
cpu ${jiffies * 0.23} 0 0 ${jiffies * 0.77} 0
@load
0.62 0.48 0.41
@mem
MemTotal: 32768000 kB
MemAvailable: 21299000 kB
SwapTotal: 4194000 kB
SwapFree: 4090000 kB
@uptime
356520 1
@hostname
homelab
@os
Ubuntu 26.04 LTS
@df
header
/dev/nvme0n1p2 ext4 490000000 196000000 294000000 40% /
/dev/nvme0n1p1 vfat 1100000 6600 1093400 1% /boot/efi
/dev/sda1 ext4 1900000000 1748000000 152000000 92% /srv/media
`);
};

const container = (n: number, name: string, state: string, health: string | null) => ({ id: String(n).repeat(64), name, state, health });
const containers = [
  container(1, "api", "running", "healthy"),
  container(2, "postgres", "running", "healthy"),
  container(3, "redis", "running", null),
  container(4, "reverse-proxy", "running", "healthy"),
  container(5, "worker", "restarting", null),
  container(6, "backup", "exited", null),
];
const usage = [["1.20%", "214MiB"], ["3.52%", "512MiB"], ["0.54%", "12.6MiB"], ["0.10%", "48MiB"]];

const session = (offline: boolean): HostSession => ({
  connect: async () => {
    if (offline) throw new SshError("unreachable", "ssh: connect to host homelab port 22: Operation timed out");
  },
  connectInteractive: async () => {},
  sample: async () => sample(),
  containers: async () => containers,
  stats: async () => new Map(usage.map(([cpu, memory], i) => [containers[i]!.id, { cpu: cpu!, memory: memory! }])),
  act: async () => {},
  logs: async (_id, line) => {
    ["listening on :8080", "GET /health 200 2ms", "GET /api/items 200 14ms", "POST /api/items 201 31ms", "GET /health 200 1ms"]
      .forEach((text, i) => line(`2026-01-15T10:0${i}:00Z ${text}`));
  },
  close: async () => {},
});

const services = (offline: boolean): Services => ({
  loadHosts: () => hosts,
  removeHost: () => {},
  addHost: async () => {},
  wake: async () => "Signal sent",
  openSession: () => session(offline),
  handOver: (run) => run(),
  quit: () => {},
  power: {
    current: (host) => host,
    report: async () => ({
      reachability: "reachable", lastConnected: new Date(2026, 0, 15, 10, 30), uptimeSeconds: 356520, strategy: "direct",
      onNetwork: true, relay: null, capabilities: { shutdown: "challenge", restart: "challenge", suspend: "no" }, checks: [],
    }),
    on: async () => ({ phase: "completed", message: "homelab is reachable" }),
    run: async () => ({ phase: "completed", message: "done" }),
    setup: async () => {},
    doctor: async () => {},
  },
});

const hex = (rgba: { toInts(): number[] }) => "#" + rgba.toInts().slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("");
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function shoot(name: string, keys: string[], { offline = false, height = 22 } = {}) {
  const setup = await testRender(<App services={services(offline)} intervals={{ sample: 50, stats: 50 }} />, { width: 92, height });
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await act(async () => void (await Bun.sleep(25)));
      await setup.renderOnce();
    }
  };
  await settle();
  for (const key of keys) {
    await act(async () => {
      if (key === "enter") setup.mockInput.pressEnter();
      else setup.mockInput.pressKey(key);
      await Bun.sleep(60);
    });
    await settle();
  }
  const frame = setup.captureSpans();
  const cw = 8.4;
  const lh = 18;
  const pad = 14;
  let body = "";
  frame.lines.forEach((line, row) => {
    let col = 0;
    for (const span of line.spans) {
      const bold = span.attributes & 1 ? ' font-weight="bold"' : "";
      // SVG collapses repeated spaces, so every run is placed at its own column.
      // Every character used by the interface is one column wide.
      for (const run of span.text.matchAll(/\S+(?: \S+)*/g)) {
        const x = (pad + (col + run.index) * cw).toFixed(1);
        body += `<text x="${x}" y="${pad + row * lh + 13}" fill="${hex(span.fg)}" textLength="${(run[0].length * cw).toFixed(1)}" lengthAdjust="spacingAndGlyphs"${bold}>${xml(run[0])}</text>\n`;
      }
      col += span.width;
    }
  });
  const w = Math.ceil(92 * cw + pad * 2);
  const h = height * lh + pad * 2;
  await Bun.write(
    `docs/images/${name}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="14">\n<rect width="${w}" height="${h}" rx="8" fill="${color.background}"/>\n${body}</svg>\n`,
  );
  await act(async () => setup.renderer.destroy());
}

await shoot("hosts", [], { height: 14 });
await shoot("overview", ["enter"]);
await shoot("containers", ["enter", "2"], { height: 18 });
await shoot("logs", ["enter", "2", "enter"], { height: 14 });
await shoot("power", ["enter", "3"], { height: 21 });
await shoot("offline", ["enter"], { offline: true, height: 12 });
process.exit(0);
