import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { wakeSchema, type Wake } from "../config/schema.ts";

/** Six 0xFF bytes followed by the MAC address sixteen times. */
export function magicPacket(mac: string): Uint8Array {
  const bytes = mac.split(/[:-]/).map((pair) => Number.parseInt(pair, 16));
  return Uint8Array.from([...Array(6).fill(0xff), ...Array(16).fill(bytes).flat()]);
}

/**
 * Broadcasts are not acknowledged and are easily lost, over Wi-Fi especially, so
 * the packet is repeated. A local wake also goes to the limited broadcast
 * address and to port 7, which some network cards expect.
 */
export async function sendWake(wake: Wake, repeats = 5): Promise<void> {
  const socket = createSocket("udp4");
  const packet = magicPacket(wake.mac);
  const addresses = wake.address ? [wake.address] : [wake.broadcast, "255.255.255.255"];
  const ports = wake.address ? [wake.port] : [...new Set([wake.port, 7])];
  // Errors are reported by the send callbacks; this keeps them from crashing.
  socket.on("error", () => {});
  try {
    await new Promise<void>((resolve) => socket.bind(0, resolve));
    socket.setBroadcast(true);
    let sent = 0;
    let failure: Error | null = null;
    for (let round = 0; round < repeats; round++) {
      for (const address of addresses) {
        for (const port of ports) {
          await new Promise<void>((resolve) =>
            socket.send(packet, port, address, (error) => {
              if (error) failure = error;
              else sent++;
              resolve();
            }),
          );
        }
      }
      await Bun.sleep(100);
    }
    if (!sent) throw failure ?? new Error("the wake signal could not be sent");
  } finally {
    socket.close();
  }
}

/** Reads the MAC and broadcast address of the interface holding the default route. */
export const DETECT_SCRIPT = `
export LC_ALL=C
dev=$(ip -4 route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
[ -n "$dev" ] || exit 1
cat "/sys/class/net/$dev/address"
ip -4 -o addr show dev "$dev" | awk '{for (i = 1; i < NF; i++) if ($i == "brd") { print $(i + 1); exit }}'
`;

export function parseDetected(output: string): Wake | null {
  const [mac, broadcast] = output.trim().split("\n");
  const parsed = wakeSchema.safeParse({ mac, broadcast });
  return parsed.success && parsed.data.mac !== "00:00:00:00:00:00" ? parsed.data : null;
}

/** Whether this computer has an interface on the network with that broadcast address. */
export function onNetwork(broadcast: string, interfaces = networkInterfaces()): boolean {
  const toNumber = (ip: string) => ip.split(".").reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
  return Object.values(interfaces)
    .flat()
    .some((entry) => {
      if (!entry || entry.internal || entry.family !== "IPv4" || entry.netmask === "255.255.255.255") return false;
      return ((toNumber(entry.address) | ~toNumber(entry.netmask)) >>> 0) === toNumber(broadcast);
    });
}
