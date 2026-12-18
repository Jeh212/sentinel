import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { addHostWizard, Cancelled } from "../cli/add.ts";
import { ask, doctor, setup } from "../cli/power.ts";
import { powerOn, powerOperation, sendSignal } from "../power/operations.ts";
import { powerReport } from "../power/report.ts";
import { dependencies } from "../power/runtime.ts";
import type { Host } from "../config/schema.ts";
import { loadConfig, removeHost } from "../config/store.ts";
import { SshHostSession } from "../session.ts";
import { App, type Services } from "./app.tsx";
import { color } from "./theme.ts";

export async function runTui(initial?: Host): Promise<void> {
  loadConfig(); // fail with a readable message before taking over the screen
  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
    backgroundColor: color.background,
    // Exiting runs the handlers that close every ssh connection.
    onDestroy: () => setTimeout(() => process.exit(0), 0),
  });

  const handOver = async <T,>(run: () => Promise<T>): Promise<T> => {
    // Ctrl+C belongs to whatever has the terminal, and must not kill the app.
    const ignore = () => {};
    process.on("SIGINT", ignore);
    await renderer.suspend();
    try {
      process.stdout.write("\n");
      return await run();
    } finally {
      await renderer.resume();
      process.removeListener("SIGINT", ignore);
    }
  };
  const power = dependencies(handOver);
  const current = (alias: string) => loadConfig().hosts.find((h) => h.alias === alias)!;

  /** Runs a command-line flow and leaves its output on screen until enter. */
  const onTerminal = (run: () => Promise<unknown>) =>
    handOver(async () => {
      try {
        await run();
        await ask("\nPress enter to go back.");
      } catch (error) {
        if (error instanceof Cancelled) return;
        console.log((error as Error).message);
        await ask("\nPress enter to go back.").catch(() => {});
      }
    });

  const services: Services = {
    loadHosts: () => loadConfig().hosts,
    removeHost,
    addHost: async () => {
      try {
        await addHostWizard();
      } catch (error) {
        if (!(error instanceof Cancelled)) throw error;
      }
    },
    wake: (host) => sendSignal(power, host, loadConfig().hosts),
    power: {
      current: (host) => current(host.alias),
      report: (host, signal) => powerReport(power, current(host.alias), loadConfig().hosts, signal),
      on: (host, options) => powerOn(power, current(host.alias), loadConfig().hosts, options),
      run: (host, operation, options) => powerOperation(power, current(host.alias), operation, options),
      setup: (host) => onTerminal(() => setup(current(host.alias))),
      doctor: (host) => onTerminal(() => doctor(current(host.alias))),
    },
    openSession: (host) => new SshHostSession(host),
    handOver,
    quit: () => renderer.destroy(),
  };

  createRoot(renderer).render(<App services={services} initial={initial} />);
}
