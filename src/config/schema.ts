import { z } from "zod";

export const SCHEMA_VERSION = 2;

export const RESERVED_ALIASES = [
  "connect", "hosts", "status", "ssh", "wake", "help", "version", "config", "update", "doctor", "logs", "power",
];

export const aliasSchema = z
  .string()
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and hyphens, starting with a letter or digit")
  .refine((alias) => !RESERVED_ALIASES.includes(alias), "this name is reserved for a command");

// None of these may start with "-", so they can never be read by ssh as options.
const sshName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/, "invalid SSH config entry name");
const userName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*\$?$/, "invalid user name");
const address = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.:%-]*$|^::[A-Fa-f0-9:.]*$/, "invalid address");
const port = z.number().int().min(1).max(65535);

export const destinationSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("config"), name: sshName }),
  z.strictObject({
    type: z.literal("address"),
    user: userName,
    host: address,
    port: port.optional(),
    identityFile: z.string().min(1).regex(/^[^-]/, "must be a file path").optional(),
  }),
]);

export const wakeSchema = z.strictObject({
  mac: z.string().regex(/^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/, "invalid MAC address"),
  broadcast: z.ipv4(),
  /** Where the packet is sent, when not the broadcast address (router forwarding). */
  address: address.optional(),
  port: port.default(9),
  /** Alias of another registered host that sends the packet from inside the network. */
  relay: z.string().optional(),
});

export const POWER_OPERATIONS = ["shutdown", "restart", "suspend"] as const;

export const powerSchema = z.strictObject({
  bootTimeoutSeconds: z.number().int().min(10).max(1800).optional(),
  shutdownTimeoutSeconds: z.number().int().min(10).max(1800).optional(),
  /** Operations offered for this host; all of them when absent. */
  operations: z.array(z.enum(POWER_OPERATIONS)).optional(),
});

export const hostSchema = z.strictObject({
  alias: aliasSchema,
  destination: destinationSchema,
  wake: wakeSchema.optional(),
  power: powerSchema.optional(),
});

export const configSchema = z
  .strictObject({ schemaVersion: z.literal(SCHEMA_VERSION), hosts: z.array(hostSchema) })
  .superRefine((config, context) => {
    const problem = (index: number, message: string) =>
      context.addIssue({ code: "custom", message, path: ["hosts", index] });
    const byAlias = new Map(config.hosts.map((h) => [h.alias, h]));
    if (byAlias.size !== config.hosts.length) {
      context.addIssue({ code: "custom", message: "host aliases must be unique", path: ["hosts"] });
    }
    config.hosts.forEach((host, index) => {
      const alias = host.wake?.relay;
      if (alias === undefined) return;
      const relay = byAlias.get(alias);
      if (!relay) problem(index, `wake relay "${alias}" is not a registered host`);
      // A relay has to be on while the host is off.
      else if (describeDestination(relay.destination) === describeDestination(host.destination)) {
        problem(index, "a host cannot be its own wake relay");
      }
    });
  });

export type Destination = z.infer<typeof destinationSchema>;
export type Wake = z.infer<typeof wakeSchema>;
export type PowerOperation = (typeof POWER_OPERATIONS)[number];
export type Host = z.infer<typeof hostSchema>;
export type Config = z.infer<typeof configSchema>;

export function describeDestination(destination: Destination): string {
  if (destination.type === "config") return destination.name;
  const port = destination.port ? `:${destination.port}` : "";
  const host = destination.host.includes(":") && port ? `[${destination.host}]` : destination.host;
  return `${destination.user}@${host}${port}`;
}
