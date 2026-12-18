// Everything that is specific to the operating system of the managed host.
import type { PowerOperation, Wake } from "../config/schema.ts";
import { sanitize } from "../text.ts";

export const OPERATIONS: Record<PowerOperation, { verb: string; method: string; label: string }> = {
  shutdown: { verb: "poweroff", method: "CanPowerOff", label: "shut down" },
  restart: { verb: "reboot", method: "CanReboot", label: "restart" },
  suspend: { verb: "suspend", method: "CanSuspend", label: "suspend" },
};

/** yes: allowed as is. challenge: needs authorization. */
export type Capability = "yes" | "challenge" | "no";
export type Capabilities = Record<PowerOperation, Capability>;

export const BOOT_ID_COMMAND = "cat /proc/sys/kernel/random/boot_id";

export const CAPABILITY_SCRIPT = `
export LC_ALL=C
for m in CanPowerOff CanReboot CanSuspend; do
  echo "$m $(busctl call org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager $m 2>/dev/null)"
done
`;

export function parseCapabilities(output: string): Capabilities {
  const read = (method: string): Capability => {
    const answer = new RegExp(`^${method} s "(\\w+)"`, "m").exec(output)?.[1];
    return answer === "yes" || answer === "challenge" ? answer : "no";
  };
  return {
    shutdown: read(OPERATIONS.shutdown.method),
    restart: read(OPERATIONS.restart.method),
    suspend: read(OPERATIONS.suspend.method),
  };
}

export const operationCommand = (operation: PowerOperation) => `systemctl ${OPERATIONS[operation].verb}`;

/** sudo itself asks for the password, on the terminal ssh gives it. */
export const sudoCommand = (operation: PowerOperation) => `sudo ${operationCommand(operation)}`;

/** A polkit rule that allows one user the three power operations and nothing else. */
export function polkitRule(user: string): string {
  if (!/^[a-z_][a-z0-9_.-]*\$?$/i.test(user)) throw new Error("unexpected user name on the host");
  const actions = ["power-off", "reboot", "suspend"].flatMap((name) => [
    `org.freedesktop.login1.${name}`,
    `org.freedesktop.login1.${name}-multiple-sessions`,
  ]);
  return `// Installed by Sentinel. Delete this file to revoke.
polkit.addRule(function (action, subject) {
  var allowed = ${JSON.stringify(actions)};
  if (allowed.indexOf(action.id) >= 0 && subject.user == ${JSON.stringify(user)}) {
    return polkit.Result.YES;
  }
});
`;
}

export const RULE_PATH = "/etc/polkit-1/rules.d/49-sentinel-power.rules";

export const installRuleCommand = (user: string) =>
  `echo ${Buffer.from(polkitRule(user)).toString("base64")} | base64 -d | sudo tee ${RULE_PATH} >/dev/null`;

/** Run on a relay. Its arguments come from the validated configuration only. */
export const RELAY_SCRIPT = `
import socket, sys, time
mac, address, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
packet = b"\\xff" * 6 + bytes.fromhex(mac.replace(":", "").replace("-", "")) * 16
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
for _ in range(3):
    s.sendto(packet, (address, port))
    time.sleep(0.3)
`;

export const relayCommand = (wake: Wake) => `python3 - '${wake.mac}' '${wake.address ?? wake.broadcast}' ${wake.port}`;

/** Wired interfaces of the host. */
export const INTERFACES_SCRIPT = `
export LC_ALL=C
default=$(ip -4 route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
for path in /sys/class/net/*; do
  [ -e "$path/device" ] && [ ! -e "$path/wireless" ] || continue
  dev=\${path##*/}
  brd=$(ip -4 -o addr show dev "$dev" | awk '{for (i = 1; i < NF; i++) if ($i == "brd") { print $(i + 1); exit }}')
  wakeup=$(cat "$path/device/power/wakeup" 2>/dev/null)
  primary=no; [ "$dev" = "$default" ] && primary=yes
  echo "if|$dev|$(cat "$path/address")|$brd|$wakeup|$primary"
done
manager=none
systemctl is-active --quiet systemd-networkd && manager=networkd
systemctl is-active --quiet NetworkManager && manager=NetworkManager
echo "manager|$manager"
echo "user|$(id -un)"
`;

export type Interface = { name: string; mac: string; broadcast: string; wakeup: string; primary: boolean };
export type NetworkInfo = { interfaces: Interface[]; manager: string; user: string };

export function parseInterfaces(output: string): NetworkInfo {
  const info: NetworkInfo = { interfaces: [], manager: "none", user: "" };
  for (const line of output.split("\n")) {
    const [kind, ...fields] = line.trim().split("|");
    if (kind === "manager") info.manager = sanitize(fields[0] ?? "none");
    if (kind === "user") info.user = sanitize(fields[0] ?? "");
    if (kind !== "if") continue;
    const [name = "", mac = "", broadcast = "", wakeup = "", primary = ""] = fields;
    // The name goes into commands run on the host.
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) continue;
    info.interfaces.push({ name, mac: sanitize(mac), broadcast: sanitize(broadcast), wakeup: sanitize(wakeup), primary: primary === "yes" });
  }
  return info;
}

/** Commands (run with the user's approval) and notes to make Magic Packet wake persist. */
export function wakeSetup(manager: string, dev: string): { command: string | null; notes: string } {
  if (manager === "NetworkManager") {
    return {
      command: `sudo nmcli connection modify "$(nmcli -g GENERAL.CONNECTION device show ${dev})" 802-3-ethernet.wake-on-lan magic && sudo ethtool -s ${dev} wol g`,
      notes: "NetworkManager keeps this setting across reboots.",
    };
  }
  if (manager === "networkd") {
    return {
      command: null,
      notes: `systemd-networkd: add "WakeOnLan=magic" to the [Link] section of a .link file matching ${dev}, then reboot.`,
    };
  }
  return {
    command: null,
    notes: `No known network manager. "sudo ethtool -s ${dev} wol g" enables it until reboot; run it from a boot script to persist.`,
  };
}

export const BIOS_NOTES = `In the BIOS/UEFI setup of that machine (Sentinel cannot change this):
  - enable "Wake on LAN", "Power On By PCI-E" or a similar option;
  - disable "ErP" / "deep sleep", which cuts power to the network card.`;
