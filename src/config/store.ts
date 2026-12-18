import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { SCHEMA_VERSION, configSchema, hostSchema, type Config, type Host } from "./schema.ts";

export class ConfigError extends Error {}

export function configPath(env: Record<string, string | undefined> = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(env.HOME || homedir(), ".config");
  return join(base, "sentinel", "config.json");
}

export function loadConfig(path = configPath()): Config {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: SCHEMA_VERSION, hosts: [] };
    throw new ConfigError(`cannot read ${path}: ${(error as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(`${path} is not valid JSON: ${(error as Error).message}`);
  }
  const version = (data as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (typeof version === "number" && version > SCHEMA_VERSION) {
    throw new ConfigError(`${path} was written by a newer Sentinel (schema ${version}); upgrade to use it`);
  }
  // Schema 2 only added optional fields. The old file is copied aside when saving.
  if (version === 1) data = { ...(data as object), schemaVersion: SCHEMA_VERSION };
  const parsed = configSchema.safeParse(data);
  if (!parsed.success) throw new ConfigError(`${path} is invalid:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

function saveConfig(config: Config, path: string): void {
  const parsed = configSchema.safeParse(config);
  if (!parsed.success) throw new ConfigError(`not saved:\n${z.prettifyError(parsed.error)}`);
  const valid = parsed.data;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Follow a symlinked config file (dotfile managers) instead of replacing the link.
  let target = path;
  try {
    target = realpathSync(path);
  } catch {}
  if (existsSync(target) && JSON.parse(readFileSync(target, "utf8")).schemaVersion === 1) {
    copyFileSync(target, `${target}.v1.bak`);
    chmodSync(`${target}.v1.bak`, 0o600);
  }
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(valid, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function addHost(host: Host, path = configPath()): void {
  const config = loadConfig(path);
  if (config.hosts.some((h) => h.alias === host.alias)) throw new ConfigError(`host "${host.alias}" already exists`);
  saveConfig({ ...config, hosts: [...config.hosts, hostSchema.parse(host)] }, path);
}

export function removeHost(alias: string, path = configPath()): void {
  const config = loadConfig(path);
  const dependents = config.hosts.filter((h) => h.wake?.relay === alias).map((h) => h.alias);
  if (dependents.length) throw new ConfigError(`"${alias}" is the wake relay of: ${dependents.join(", ")}`);
  const hosts = config.hosts.filter((h) => h.alias !== alias);
  if (hosts.length === config.hosts.length) throw new ConfigError(`no host named "${alias}"`);
  saveConfig({ ...config, hosts }, path);
}

export function updateHost(host: Host, path = configPath()): void {
  const config = loadConfig(path);
  if (!config.hosts.some((h) => h.alias === host.alias)) throw new ConfigError(`no host named "${host.alias}"`);
  saveConfig({ ...config, hosts: config.hosts.map((h) => (h.alias === host.alias ? host : h)) }, path);
}

export function findHost(alias: string, path = configPath()): Host {
  const host = loadConfig(path).hosts.find((h) => h.alias === alias);
  if (!host) throw new ConfigError(`no host named "${alias}" (see: sentinel hosts)`);
  return host;
}
