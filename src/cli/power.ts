import { createInterface } from "node:readline/promises";
import { hostSchema, type Host, type PowerOperation } from "../config/schema.ts";
import { findHost, loadConfig, updateHost } from "../config/store.ts";
import {
  BIOS_NOTES, INTERFACES_SCRIPT, OPERATIONS, RULE_PATH, installRuleCommand, parseInterfaces, polkitRule, wakeSetup,
} from "../power/linux.ts";
import { capabilities, powerOn, powerOperation, type Result } from "../power/operations.ts";
import { operationText, powerReport } from "../power/report.ts";
import { dependencies } from "../power/runtime.ts";
import { Connection } from "../ssh/connection.ts";
import { duration } from "../tui/format.ts";
import { Cancelled } from "./add.ts";

export const EXIT: Record<Result["phase"], number> = { completed: 0, failed: 1, "timed out": 3, cancelled: 130 };

/** One question on the plain terminal. Ctrl+C or end of input cancels. */
export async function ask(question: string): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const controller = new AbortController();
  prompt.on("SIGINT", () => controller.abort());
  prompt.on("close", () => controller.abort());
  try {
    return (await prompt.question(question, { signal: controller.signal })).trim();
  } catch {
    throw new Cancelled("cancelled");
  } finally {
    prompt.close();
  }
}

const yes = async (question: string) => /^y(es)?$/i.test(await ask(`${question} [y/N] `));

/** What the user must know before confirming. */
export function confirmationText(host: Host, operation: PowerOperation): string {
  const { label } = OPERATIONS[operation];
  const warning =
    operation === "restart"
      ? ""
      : !host.wake
        ? " Wake-on-LAN is not set up: Sentinel will not be able to power it on again."
        : !host.wake.relay
          ? " It has no wake relay: you can power it on again only from its local network."
          : "";
  return `${label[0]!.toUpperCase()}${label.slice(1)} "${host.alias}"?${warning}`;
}

async function withCancel(run: (signal: AbortSignal) => Promise<Result>): Promise<number> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGINT", cancel);
  try {
    return EXIT[(await run(controller.signal)).phase];
  } finally {
    process.removeListener("SIGINT", cancel);
  }
}

const print = (phase: string, message: string) => console.log(`[${phase}] ${message}`);

export function on(host: Host): Promise<number> {
  return withCancel((signal) => powerOn(dependencies(), host, loadConfig().hosts, { signal, onProgress: print }));
}

export async function operate(host: Host, operation: PowerOperation): Promise<number> {
  if (!process.stdin.isTTY || !(await yes(confirmationText(host, operation)))) {
    console.log("Cancelled: confirmation in a terminal is required.");
    return EXIT.cancelled;
  }
  return withCancel((signal) => powerOperation(dependencies(), host, operation, { signal, onProgress: print }));
}

export async function status(host: Host): Promise<number> {
  const report = await powerReport(dependencies(), host, loadConfig().hosts);
  const rows = [
    ["Host", host.alias],
    ["Availability", report.reachability],
    ["Last connected", report.lastConnected?.toLocaleString() ?? "never"],
    ["Uptime", report.uptimeSeconds === null ? "unavailable" : duration(report.uptimeSeconds)],
    ["Wake-on-LAN", report.strategy],
    ...(report.relay ? [["Wake relay", `${report.relay.alias}: ${report.relay.detail}`]] : []),
    ...Object.entries(OPERATIONS).map(([operation, { label }]) => [
      label,
      report.capabilities ? operationText(report.capabilities[operation as PowerOperation]) : "unknown while unreachable",
    ]),
  ];
  for (const [label, value] of rows) console.log(`${label!.padEnd(16)}${value}`);
  return report.reachability === "reachable" ? 0 : 1;
}

export async function doctor(host: Host): Promise<number> {
  const report = await powerReport(dependencies(), host, loadConfig().hosts);
  for (const check of report.checks) console.log(`${check.ok ? "ok  " : "FAIL"} ${check.label}: ${check.detail}`);
  console.log(`\n${BIOS_NOTES}`);
  return report.checks.every((check) => check.ok) ? 0 : 1;
}

export async function setup(host: Host): Promise<number> {
  const { hosts } = loadConfig();
  const connection = new Connection(host.destination);
  try {
    console.log(`\nPower setup for ${host.alias} (Ctrl+C cancels; nothing changes without your "y")\n`);
    await connection.connectInteractive();
    const network = parseInterfaces((await connection.exec("sh -s", { input: INTERFACES_SCRIPT })).stdout);
    const cards = network.interfaces;
    if (!cards.length) throw new Cancelled("no wired network interface found; Wake-on-LAN needs one");

    console.log("Wired interfaces:");
    cards.forEach((card, i) =>
      console.log(`  ${i + 1}. ${card.name}  ${card.mac}  broadcast ${card.broadcast || "unknown"}  wake ${card.wakeup || "unsupported"}${card.primary ? "  (default route)" : ""}`),
    );
    const preferred = Math.max(0, cards.findIndex((card) => card.primary));
    const card = cards[Number((await ask(`Interface [${preferred + 1}]: `)) || preferred + 1) - 1];
    if (!card) throw new Cancelled("no such interface");

    if (await yes(`Show what ${card.name} supports? Runs "sudo ethtool" on the host.`)) {
      console.log('Look for "g" in "Supports Wake-on"; "Wake-on: g" means enabled.');
      await connection.runInteractive(`sudo ethtool ${card.name} | grep Wake-on`);
    }

    const change = wakeSetup(network.manager, card.name);
    console.log(`\nNetwork manager: ${network.manager}. ${change.notes}`);
    if (change.command) {
      console.log(`Command to enable Magic Packet wake persistently:\n  ${change.command}`);
      if (await yes("Run it on the host now?")) {
        const code = await connection.runInteractive(change.command);
        console.log(code === 0 ? "Done." : `It failed (exit ${code}); nothing else was changed by Sentinel.`);
      }
    }
    console.log(`\n${BIOS_NOTES}\n`);

    const others = hosts.filter((h) => h.alias !== host.alias);
    let relay = host.wake?.relay;
    if (others.length) {
      console.log("A wake relay is another host, always on, in the same network. It lets you wake this one from outside.");
      const answer = await ask(`Relay alias (${others.map((h) => h.alias).join(", ")}), "-" for none [${relay ?? "-"}]: `);
      if (answer === "-") relay = undefined;
      else if (answer) relay = answer;
    } else {
      console.log("No other host is registered, so wake works only from the same network (direct).");
    }
    const broadcast = card.broadcast || (await ask("Broadcast address (e.g. 192.168.1.255): "));

    const found = await capabilities(connection);
    console.log("\nPower operations:");
    for (const [operation, { label }] of Object.entries(OPERATIONS)) {
      console.log(`  ${label}: ${operationText(found[operation as PowerOperation])}`);
    }
    if (Object.values(found).includes("challenge")) {
      console.log(`\nOptional: a rule in ${RULE_PATH} lets "${network.user}" do these three operations without a password:\n`);
      console.log(polkitRule(network.user));
      console.log("Anyone with access to that SSH account could then power the host off.");
      if (await yes("Install it?")) {
        const code = await connection.runInteractive(installRuleCommand(network.user));
        console.log(code === 0 ? "Rule installed." : `It failed (exit ${code}).`);
      }
    }

    const updated = hostSchema.parse({
      ...host,
      wake: {
        mac: card.mac,
        broadcast,
        port: host.wake?.port ?? 9,
        ...(host.wake?.address ? { address: host.wake.address } : {}),
        ...(relay ? { relay } : {}),
      },
    });
    console.log(`\nMAC ${updated.wake!.mac}, broadcast ${updated.wake!.broadcast}, port ${updated.wake!.port}, ${relay ? `through relay ${relay}` : "direct"}`);
    if (!(await yes("Save this configuration?"))) throw new Cancelled("not saved");
    updateHost(updated);
    console.log(`Saved. Check it with: sentinel power doctor ${host.alias}`);
    return 0;
  } finally {
    await connection.close();
  }
}

const COMMANDS: Record<string, (host: Host) => Promise<number>> = {
  setup,
  status,
  doctor,
  on,
  off: (host) => operate(host, "shutdown"),
  restart: (host) => operate(host, "restart"),
  suspend: (host) => operate(host, "suspend"),
};

export function powerCommand(sub: string, alias: string): Promise<number> | null {
  return COMMANDS[sub] && Object.hasOwn(COMMANDS, sub) ? COMMANDS[sub](findHost(alias)) : null;
}
