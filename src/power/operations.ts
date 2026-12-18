// Orchestration of power operations: states, timeouts, cancellation. It knows
// nothing about the terminal, and reaches hosts only through `Remote`.
import type { Host, PowerOperation, Wake } from "../config/schema.ts";
import { SshError, describeFailure } from "../ssh/errors.ts";
import type { ExecOptions, ExecResult } from "../ssh/connection.ts";
import { sanitize } from "../text.ts";
import {
  BOOT_ID_COMMAND, CAPABILITY_SCRIPT, OPERATIONS, RELAY_SCRIPT, operationCommand, parseCapabilities, relayCommand,
  sudoCommand, type Capabilities,
} from "./linux.ts";

export interface Remote {
  connect(signal?: AbortSignal): Promise<void>;
  connectInteractive(): Promise<void>;
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  runInteractive(command: string): Promise<number>;
  close(): Promise<void>;
}

export type Dependencies = {
  remote(host: Host): Remote;
  send(wake: Wake): Promise<void>;
  onNetwork(broadcast: string): boolean;
  /** Releases the terminal around something that may prompt the user. */
  handOver<T>(run: () => Promise<T>): Promise<T>;
  connected(alias: string): void;
  lock(alias: string): (() => void) | null;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
};

export type Phase =
  | "waking" | "waiting for boot" | "shutting down" | "restarting" | "suspending"
  | "completed" | "timed out" | "failed" | "cancelled";
export type Result = { phase: "completed" | "timed out" | "failed" | "cancelled"; message: string };
export type Progress = (phase: Phase, message: string) => void;
export type Options = { onProgress?: Progress; signal?: AbortSignal };

const DEFAULT_BOOT_SECONDS = 180;
const DEFAULT_SHUTDOWN_SECONDS = 90;
const RESEND_MS = 30_000;
const PAUSE_MS = 3000;

class Failed extends Error {}

const reason = (error: unknown) =>
  error instanceof SshError ? `${describeFailure(error.kind)} (${error.message})` : (error as Error).message;

/** Connects, letting ssh prompt for credentials if that is what is missing. */
async function connectAsking(deps: Dependencies, remote: Remote, signal?: AbortSignal) {
  try {
    await remote.connect(signal);
  } catch (error) {
    if (!(error instanceof SshError) || (error.kind !== "auth" && error.kind !== "host-key-unknown")) throw error;
    await deps.handOver(() => remote.connectInteractive());
  }
}

/** One fresh connection attempt: an old shared connection proves nothing. */
async function reach(remote: Remote, signal?: AbortSignal): Promise<SshError | null> {
  await remote.close();
  try {
    await remote.connect(signal);
    return null;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SshError) return error;
    throw error;
  }
}

/**
 * Sends the magic packet: directly, through the relay, or both. Sending says
 * nothing about whether the host woke up.
 */
export async function sendSignal(deps: Dependencies, host: Host, hosts: Host[], signal?: AbortSignal): Promise<string> {
  const wake = host.wake;
  if (!wake) throw new Failed(`Wake-on-LAN is not set up for ${host.alias} (run: sentinel power setup ${host.alias})`);
  const local = deps.onNetwork(wake.broadcast);
  const relay = hosts.find((h) => h.alias === wake.relay);
  const sent: string[] = [];
  let relayProblem = "";

  if (local || !relay) {
    await deps.send(wake);
    sent.push("from this computer");
  }
  if (relay) {
    const remote = deps.remote(relay);
    try {
      await connectAsking(deps, remote, signal);
      const result = await remote.exec(relayCommand(wake), { input: RELAY_SCRIPT, signal });
      if (result.code !== 0) {
        throw new Failed(result.code === 127 ? "python3 is not installed on it" : sanitize(result.stderr.trim().split("\n").at(-1) ?? ""));
      }
      sent.push(`by relay ${relay.alias}`);
    } catch (error) {
      signal?.throwIfAborted();
      relayProblem = `relay ${relay.alias} unavailable: ${reason(error)}`;
      if (!sent.length) throw new Failed(relayProblem);
    } finally {
      await remote.close();
    }
  }
  const warning =
    !local && !relay
      ? ". This computer is not on the host's network, so the signal will probably not arrive"
      : relayProblem && `. Note: ${relayProblem}`;
  return `Signal sent ${sent.join(" and ")}${warning}`;
}

async function guarded(deps: Dependencies, host: Host, options: Options, run: () => Promise<Result>): Promise<Result> {
  const release = deps.lock(host.alias);
  if (!release) {
    const busy: Result = { phase: "failed", message: `another power operation is running on ${host.alias}` };
    options.onProgress?.(busy.phase, busy.message);
    return busy;
  }
  let result: Result;
  try {
    result = await run();
  } catch (error) {
    result = options.signal?.aborted
      ? { phase: "cancelled", message: "Cancelled. Anything already sent to the host is not undone." }
      : { phase: "failed", message: reason(error) };
  } finally {
    release();
  }
  options.onProgress?.(result.phase, result.message);
  return result;
}

export function powerOn(deps: Dependencies, host: Host, hosts: Host[], options: Options = {}): Promise<Result> {
  const { signal, onProgress = () => {} } = options;
  return guarded(deps, host, options, async () => {
    const target = deps.remote(host);
    try {
      onProgress("waking", `Checking whether ${host.alias} already answers`);
      const before = await reach(target, signal);
      if (!before) {
        deps.connected(host.alias);
        return { phase: "completed", message: `${host.alias} already answers; nothing was sent` };
      }
      if (before.kind !== "unreachable") return { phase: "failed", message: `${host.alias} is on, but: ${reason(before)}` };

      const sent = await sendSignal(deps, host, hosts, signal);
      const seconds = host.power?.bootTimeoutSeconds ?? DEFAULT_BOOT_SECONDS;
      onProgress("waiting for boot", `${sent}. Waiting up to ${seconds}s`);
      const deadline = deps.now() + seconds * 1000;
      let lastSent = deps.now();
      while (deps.now() < deadline) {
        await deps.sleep(PAUSE_MS, signal);
        const problem = await reach(target, signal);
        if (!problem) {
          deps.connected(host.alias);
          return { phase: "completed", message: `${host.alias} is reachable` };
        }
        if (problem.kind !== "unreachable") return { phase: "failed", message: `${host.alias} answered, but: ${reason(problem)}` };
        if (deps.now() - lastSent >= RESEND_MS) {
          lastSent = deps.now();
          await sendSignal(deps, host, hosts, signal);
        }
      }
      return { phase: "timed out", message: `No response from ${host.alias} in ${seconds}s. Sentinel cannot tell whether it is powered on` };
    } finally {
      await target.close();
    }
  });
}

export async function capabilities(remote: Remote, signal?: AbortSignal): Promise<Capabilities> {
  return parseCapabilities((await remote.exec("sh -s", { input: CAPABILITY_SCRIPT, signal })).stdout);
}

/** Shut down, restart or suspend. The caller has already confirmed with the user. */
export function powerOperation(
  deps: Dependencies,
  host: Host,
  operation: PowerOperation,
  options: Options = {},
): Promise<Result> {
  const { signal, onProgress = () => {} } = options;
  const { label } = OPERATIONS[operation];
  const phase = operation === "shutdown" ? "shutting down" : operation === "restart" ? "restarting" : "suspending";

  return guarded(deps, host, options, async () => {
    if (host.power?.operations && !host.power.operations.includes(operation)) {
      return { phase: "failed", message: `${label} is disabled for ${host.alias} in the configuration` };
    }
    const target = deps.remote(host);
    try {
      onProgress(phase, `Connecting to ${host.alias}`);
      await connectAsking(deps, target, signal);
      const capability = (await capabilities(target, signal))[operation];
      if (capability === "no") return { phase: "failed", message: `${host.alias} does not support ${label} (or has no systemd-logind)` };

      const bootId = operation === "restart" ? (await target.exec(BOOT_ID_COMMAND, { signal })).stdout.trim() : "";
      signal?.throwIfAborted();
      onProgress(phase, `Asking ${host.alias} to ${label}`);
      try {
        if (capability === "yes") {
          const result = await target.exec(operationCommand(operation), { signal });
          if (result.code !== 0) throw new Failed(sanitize(result.stderr.trim().split("\n").at(-1) ?? "refused"));
        } else {
          const code = await deps.handOver(() => target.runInteractive(sudoCommand(operation)));
          // 255: the link dropped, which the operation itself can cause.
          if (code !== 0 && code !== 255) throw new Failed(`not authorized or cancelled at the sudo prompt (exit ${code})`);
        }
      } catch (error) {
        if (!(error instanceof SshError) || error.kind !== "unreachable") throw error;
      }

      const seconds =
        operation === "restart"
          ? (host.power?.bootTimeoutSeconds ?? DEFAULT_BOOT_SECONDS)
          : (host.power?.shutdownTimeoutSeconds ?? DEFAULT_SHUTDOWN_SECONDS);
      onProgress(phase, `Request sent. Watching ${host.alias} for up to ${seconds}s`);
      const deadline = deps.now() + seconds * 1000;
      let silent = 0;
      while (deps.now() < deadline) {
        await deps.sleep(PAUSE_MS, signal);
        const problem = await reach(target, signal);
        if (operation === "restart") {
          if (problem) continue;
          // A new boot id is the proof that it really restarted.
          const current = await target.exec(BOOT_ID_COMMAND, { signal }).then((r) => r.stdout.trim(), () => "");
          if (current && current !== bootId) {
            deps.connected(host.alias);
            return { phase: "completed", message: `${host.alias} restarted and is reachable` };
          }
        } else {
          silent = problem?.kind === "unreachable" ? silent + 1 : 0;
          if (silent === 2) {
            return { phase: "completed", message: `${host.alias} accepted the request and no longer answers (its power state cannot be confirmed)` };
          }
        }
      }
      const waiting = operation === "restart" ? "did not come back" : "still answers";
      return { phase: "timed out", message: `${host.alias} ${waiting} after ${seconds}s` };
    } finally {
      await target.close();
    }
  });
}
