// Small facts kept between runs, and the lock that keeps two power operations apart.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export function stateDir(env: Record<string, string | undefined> = process.env): string {
  const xdg = env.XDG_STATE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(env.HOME || homedir(), ".local", "state"), "sentinel");
}

function readSeen(dir: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) ?? {};
  } catch {
    return {};
  }
}

export function lastConnected(alias: string, dir = stateDir()): Date | null {
  const value = new Date(readSeen(dir)[alias] ?? "");
  return Number.isNaN(value.getTime()) ? null : value;
}

export function recordConnected(alias: string, dir = stateDir()): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dir, `state.${process.pid}.tmp`);
    writeFileSync(temporary, JSON.stringify({ ...readSeen(dir), [alias]: new Date().toISOString() }), { mode: 0o600 });
    renameSync(temporary, join(dir, "state.json"));
  } catch {
    // Losing this information must never break a connection.
  }
}

/** Returns a release function, or null when another operation holds the host. */
export function lockHost(alias: string, dir = stateDir()): (() => void) | null {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${alias}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 });
      return () => rmSync(path, { force: true });
    } catch {
      let owner = 0;
      try {
        owner = Number(readFileSync(path, "utf8"));
        if (owner) process.kill(owner, 0);
        return null;
      } catch (error) {
        // Only a dead owner's lock may be taken over.
        if ((error as NodeJS.ErrnoException).code === "EPERM") return null;
        rmSync(path, { force: true });
      }
    }
  }
  return null;
}
