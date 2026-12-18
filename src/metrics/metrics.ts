import { sanitize } from "../text.ts";

/** Runs on the host through `sh -s`. Every section may be missing. */
export const SAMPLE_SCRIPT = `
export LC_ALL=C
echo "@stat"; head -n 1 /proc/stat
echo "@load"; cat /proc/loadavg
echo "@mem"; cat /proc/meminfo
echo "@uptime"; cat /proc/uptime
echo "@hostname"; cat /proc/sys/kernel/hostname
echo "@os"; . /etc/os-release && echo "$PRETTY_NAME"
echo "@df"; df -P -k -T -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs
true
`;

export type CpuTimes = { total: number; idle: number };
export type Usage = { used: number; total: number };
export type Filesystem = { mount: string; used: number; total: number; percent: number };

/** null means unavailable: it must never be shown as zero. */
export type Sample = {
  cpu: CpuTimes | null;
  load: [number, number, number] | null;
  memory: Usage | null;
  swap: Usage | null;
  uptimeSeconds: number | null;
  hostname: string | null;
  os: string | null;
  filesystems: Filesystem[] | null;
};

function sections(output: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of output.split("\n")) {
    const header = /^@(\w+)$/.exec(line);
    if (header) found.set(header[1]!, (current = []));
    else if (line.trim()) current?.push(line);
  }
  return found;
}

function parseCpu(line: string | undefined): CpuTimes | null {
  const [label, ...fields] = line?.trim().split(/\s+/) ?? [];
  // user nice system idle iowait irq softirq steal; guest time is already in user.
  const values = fields.slice(0, 8).map(Number);
  if (label !== "cpu" || values.length < 4 || values.some(Number.isNaN)) return null;
  return {
    total: values.reduce((sum, value) => sum + value, 0),
    idle: values[3]! + (values[4] ?? 0),
  };
}

export function cpuPercent(previous: CpuTimes | null, current: CpuTimes | null): number | null {
  if (!previous || !current) return null;
  const total = current.total - previous.total;
  if (total <= 0) return null;
  return Math.min(100, Math.max(0, (1 - (current.idle - previous.idle) / total) * 100));
}

export function parseSample(output: string): Sample {
  const found = sections(output);
  const first = (name: string) => found.get(name)?.[0];

  const meminfo = new Map(
    (found.get("mem") ?? []).map((line) => {
      const [key, value] = line.split(":");
      return [key!, Number.parseInt(value ?? "", 10) * 1024] as const;
    }),
  );
  const usage = (totalKey: string, freeKey: string): Usage | null => {
    const total = meminfo.get(totalKey);
    const free = meminfo.get(freeKey);
    if (total === undefined || free === undefined || Number.isNaN(total + free)) return null;
    return { used: total - free, total };
  };

  const load = first("load")?.split(/\s+/).slice(0, 3).map(Number);
  const uptime = Number.parseFloat(first("uptime") ?? "");
  const filesystems = (found.get("df") ?? []).slice(1).flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    const [, , total, used, , capacity, ...mount] = fields;
    const filesystem = {
      mount: sanitize(mount.join(" ")),
      total: Number(total) * 1024,
      used: Number(used) * 1024,
      percent: Number.parseInt(capacity ?? "", 10),
    };
    return mount.length && !Number.isNaN(filesystem.total + filesystem.used + filesystem.percent) ? [filesystem] : [];
  });

  return {
    cpu: parseCpu(first("stat")),
    load: load?.length === 3 && !load.some(Number.isNaN) ? (load as [number, number, number]) : null,
    memory: usage("MemTotal", "MemAvailable"),
    swap: usage("SwapTotal", "SwapFree"),
    uptimeSeconds: Number.isNaN(uptime) ? null : uptime,
    hostname: first("hostname") ? sanitize(first("hostname")!) : null,
    os: first("os") ? sanitize(first("os")!) : null,
    filesystems: filesystems.length ? filesystems : null,
  };
}
