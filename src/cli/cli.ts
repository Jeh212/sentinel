import { createInterface } from "node:readline/promises";
import { describeDestination, type Host } from "../config/schema.ts";
import { ConfigError, findHost, loadConfig, removeHost } from "../config/store.ts";
import { Connection } from "../ssh/connection.ts";
import { SshError, describeFailure } from "../ssh/errors.ts";
import { addHostWizard, Cancelled } from "./add.ts";
import { on as powerOn, powerCommand } from "./power.ts";
import pkg from "../../package.json" with { type: "json" };

const USAGE = `Usage:
  sentinel                       open the terminal interface
  sentinel <alias>               open a host (same as: sentinel connect <alias>)
  sentinel hosts                 list registered hosts
  sentinel hosts add             register a host
  sentinel hosts remove <alias>  remove a host from Sentinel
  sentinel status <alias>        test the connection once
  sentinel ssh <alias>           open an SSH session
  sentinel wake <alias>          same as: sentinel power on <alias>
  sentinel power setup <alias>   configure Wake-on-LAN and power permissions
  sentinel power status <alias>  availability and available operations
  sentinel power doctor <alias>  diagnose Wake-on-LAN
  sentinel power on|off|restart|suspend <alias>
  sentinel version | help`;

class UsageError extends Error {}

const only = (args: string[], count: number) => {
  if (args.length !== count) throw new UsageError(USAGE);
  return args;
};

async function tui(host?: Host) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new UsageError("the interface needs a terminal");
  // Loaded only when needed, so plain commands start fast.
  const { runTui } = await import("../tui/run.tsx");
  await runTui(host);
}

async function status(host: Host): Promise<number> {
  const connection = new Connection(host.destination);
  try {
    await connection.connect();
    console.log(`${host.alias}: connected`);
    return 0;
  } catch (error) {
    if (!(error instanceof SshError)) throw error;
    console.log(`${host.alias}: ${describeFailure(error.kind)} (${error.message})`);
    return 1;
  } finally {
    await connection.close();
  }
}

async function remove(alias: string): Promise<number> {
  findHost(alias);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    prompt.on("close", () => resolve(""));
    void prompt.question(`Remove "${alias}" from Sentinel? The machine is not touched. [y/N] `).then(resolve, () => resolve(""));
  });
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log("Cancelled.");
    return 1;
  }
  removeHost(alias);
  console.log(`Removed ${alias}.`);
  return 0;
}

async function dispatch(args: string[]): Promise<number | void> {
  const [command, ...rest] = args;
  switch (command) {
    case undefined:
      return tui();
    case "help":
    case "--help":
    case "-h":
      return void console.log(USAGE);
    case "version":
    case "--version":
      return void console.log(pkg.version);
    case "connect":
      return tui(findHost(only(rest, 1)[0]!));
    case "status":
      return status(findHost(only(rest, 1)[0]!));
    case "wake":
      return powerOn(findHost(only(rest, 1)[0]!));
    case "power": {
      const [sub, alias] = only(rest, 2);
      if (["setup", "off", "restart", "suspend"].includes(sub!) && !process.stdin.isTTY) {
        throw new UsageError(`power ${sub} needs a terminal`);
      }
      const running = powerCommand(sub!, alias!);
      if (!running) throw new UsageError(USAGE);
      return running;
    }
    case "ssh": {
      const argv = new Connection(findHost(only(rest, 1)[0]!).destination).shellArgv();
      return await Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
    }
    case "hosts": {
      const [sub, ...more] = rest;
      if (sub === undefined) {
        const { hosts } = loadConfig();
        if (hosts.length === 0) console.log("No hosts yet. Run: sentinel hosts add");
        for (const host of hosts) console.log(`${host.alias.padEnd(24)} ${describeDestination(host.destination)}`);
        return 0;
      }
      if (sub === "add") {
        only(more, 0);
        if (!process.stdin.isTTY) throw new UsageError("registering a host needs a terminal");
        await addHostWizard();
        return 0;
      }
      if (sub === "remove") return remove(only(more, 1)[0]!);
      throw new UsageError(USAGE);
    }
    default:
      if (command.startsWith("-")) throw new UsageError(USAGE);
      only(rest, 0);
      return tui(findHost(command));
  }
}

export async function main(args: string[]): Promise<void> {
  try {
    const code = await dispatch(args);
    if (typeof code === "number") process.exit(code);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ConfigError || error instanceof Cancelled) {
      console.error(error.message);
      process.exit(error instanceof UsageError ? 2 : 1);
    }
    throw error;
  }
}
