// Read-only answers for `power status` and `power doctor`.
import { describeDestination, type Host } from "../config/schema.ts";
import { SshError, describeFailure } from "../ssh/errors.ts";
import { INTERFACES_SCRIPT, OPERATIONS, parseInterfaces, type Capabilities } from "./linux.ts";
import { lastConnected } from "./local-state.ts";
import { capabilities, type Dependencies } from "./operations.ts";

export type Check = { ok: boolean; label: string; detail: string };

export type PowerReport = {
  reachability: "reachable" | "unreachable" | "authentication failed" | string;
  lastConnected: Date | null;
  uptimeSeconds: number | null;
  strategy: "not set up" | "direct" | "relay";
  onNetwork: boolean | null;
  relay: { alias: string; available: boolean; detail: string } | null;
  capabilities: Capabilities | null;
  checks: Check[];
};

export function operationText(capability: string): string {
  if (capability === "yes") return "available";
  if (capability === "challenge") return "available, asks for the sudo password";
  return "unavailable on this host";
}

export async function powerReport(deps: Dependencies, host: Host, hosts: Host[], signal?: AbortSignal): Promise<PowerReport> {
  const checks: Check[] = [];
  const check = (ok: boolean, label: string, detail: string) => checks.push({ ok, label, detail });
  const wake = host.wake;
  const report: PowerReport = {
    reachability: "unknown",
    lastConnected: null,
    uptimeSeconds: null,
    strategy: !wake ? "not set up" : wake.relay ? "relay" : "direct",
    onNetwork: wake ? deps.onNetwork(wake.broadcast) : null,
    relay: null,
    capabilities: null,
    checks,
  };

  check(!!wake, "Wake-on-LAN configuration", wake ? `${wake.mac} via ${wake.address ?? wake.broadcast}:${wake.port}` : `run: sentinel power setup ${host.alias}`);
  if (wake) {
    check(
      report.onNetwork! || !!wake.relay,
      "Path for the wake signal",
      report.onNetwork
        ? "this computer is on the host's network (guest or isolated Wi-Fi may still block broadcasts)"
        : wake.relay
          ? `not on the host's network: the relay ${wake.relay} is needed`
          : "not on the host's network and no relay is configured",
    );
  }

  const relayHost = hosts.find((h) => h.alias === wake?.relay);
  if (relayHost) {
    const remote = deps.remote(relayHost);
    try {
      await remote.connect(signal);
      const python = (await remote.exec("command -v python3", { signal })).code === 0;
      report.relay = { alias: relayHost.alias, available: python, detail: python ? "reachable" : "python3 is not installed" };
    } catch (error) {
      if (!(error instanceof SshError)) throw error;
      report.relay = { alias: relayHost.alias, available: false, detail: describeFailure(error.kind) };
    } finally {
      await remote.close();
    }
    check(report.relay.available, `Wake relay ${report.relay.alias}`, `${report.relay.detail} (${describeDestination(relayHost.destination)})`);
  }

  const remote = deps.remote(host);
  try {
    await remote.connect(signal);
    report.reachability = "reachable";
    deps.connected(host.alias);
    check(true, "SSH connection", "reachable");
    const uptime = Number.parseFloat((await remote.exec("cat /proc/uptime", { signal })).stdout);
    report.uptimeSeconds = Number.isNaN(uptime) ? null : uptime;

    if (wake) {
      const network = parseInterfaces((await remote.exec("sh -s", { input: INTERFACES_SCRIPT, signal })).stdout);
      const mac = wake.mac.toLowerCase().replaceAll("-", ":");
      const card = network.interfaces.find((i) => i.mac.toLowerCase() === mac);
      check(!!card, "Network card", card ? `${card.name} has the configured MAC` : "no wired interface has the configured MAC");
      if (card) {
        check(card.wakeup === "enabled", `Wake on ${card.name}`, card.wakeup === "enabled" ? "enabled now (check that it persists after a reboot)" : "disabled: run power setup");
      }
    }
    report.capabilities = await capabilities(remote, signal);
    for (const [operation, { label }] of Object.entries(OPERATIONS)) {
      const capability = report.capabilities[operation as keyof Capabilities];
      // Suspend is optional on a server, so its absence is not a problem.
      check(capability !== "no" || operation === "suspend", label, operationText(capability));
    }
  } catch (error) {
    if (!(error instanceof SshError)) throw error;
    report.reachability = describeFailure(error.kind);
    check(false, "SSH connection", `${report.reachability} (this does not mean the host is powered off)`);
  } finally {
    await remote.close();
  }
  report.lastConnected = lastConnected(host.alias);
  return report;
}
