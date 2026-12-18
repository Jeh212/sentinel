// The real dependencies of the power operations.
import { Connection } from "../ssh/connection.ts";
import { lockHost, recordConnected } from "./local-state.ts";
import type { Dependencies } from "./operations.ts";
import { onNetwork, sendWake } from "./wake.ts";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export const dependencies = (handOver: Dependencies["handOver"] = (run) => run()): Dependencies => ({
  remote: (host) => new Connection(host.destination),
  send: sendWake,
  onNetwork,
  handOver,
  connected: recordConnected,
  lock: lockHost,
  sleep,
  now: Date.now,
});
