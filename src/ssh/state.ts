import type { FailureKind } from "./errors.ts";

export type ConnectionState = "connecting" | "connected" | FailureKind;

/**
 * Delay before the next automatic attempt, or undefined when only the user can
 * fix the problem. Only network failures are retried.
 */
export function retryDelay(state: ConnectionState, attempt: number): number | undefined {
  if (state !== "unreachable") return undefined;
  return Math.min(2000 * 2 ** attempt, 30_000);
}
