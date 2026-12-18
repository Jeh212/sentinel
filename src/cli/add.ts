import { createInterface } from "node:readline/promises";
import { aliasSchema, destinationSchema, hostSchema, wakeSchema, type Destination, type Host, type Wake } from "../config/schema.ts";
import { addHost, loadConfig } from "../config/store.ts";
import { Connection } from "../ssh/connection.ts";
import { SshError, describeFailure } from "../ssh/errors.ts";
import { sanitize } from "../text.ts";
import { DETECT_SCRIPT, parseDetected } from "../power/wake.ts";

export class Cancelled extends Error {}

/** The registration flow, shared by `sentinel hosts add` and the TUI. */
export async function addHostWizard(): Promise<Host> {
  const { hosts } = loadConfig();
  const controller = new AbortController();
  let prompt = createPrompt();

  function createPrompt() {
    const created = createInterface({ input: process.stdin, output: process.stdout });
    created.on("SIGINT", () => controller.abort());
    return created;
  }

  async function ask(question: string): Promise<string> {
    try {
      return (await prompt.question(question, { signal: controller.signal })).trim();
    } catch {
      throw new Cancelled("cancelled");
    }
  }

  async function askValid<T>(question: string, check: (answer: string) => T): Promise<T> {
    for (;;) {
      const answer = await ask(question);
      try {
        return check(answer);
      } catch (error) {
        const issues = (error as { issues?: { message: string }[] }).issues;
        console.log(`  ${issues?.[0]?.message ?? (error as Error).message}`);
      }
    }
  }

  try {
    console.log("\nRegister a host (Ctrl+C cancels)\n");
    const alias = await askValid("Alias (e.g. homelab): ", (answer) => {
      if (hosts.some((h) => h.alias === answer)) throw new Error("that alias is already registered");
      return aliasSchema.parse(answer);
    });

    console.log("\nSSH destination: a Host entry of your ~/.ssh/config, or user@address.");
    let destination: Destination = await askValid("Destination: ", (answer) => {
      const at = answer.lastIndexOf("@");
      return destinationSchema.parse(
        at === -1
          ? { type: "config", name: answer }
          : { type: "address", user: answer.slice(0, at), host: answer.slice(at + 1) },
      );
    });
    if (destination.type === "address") {
      const base = destination;
      destination = await askValid("Port [22]: ", (answer) =>
        destinationSchema.parse(answer ? { ...base, port: Number(answer) } : base),
      );
      const withPort = destination;
      destination = await askValid("Identity file [ssh default]: ", (answer) =>
        destinationSchema.parse(answer ? { ...withPort, identityFile: answer } : withPort),
      );
    }

    console.log("\nTesting the connection...");
    // ssh needs the terminal to itself while it asks questions.
    prompt.close();
    const connection = new Connection(destination);
    let wake: Wake | null = null;
    let connected = false;
    try {
      await connection.connectInteractive();
      connected = true;
      const system = await connection.exec(". /etc/os-release && echo \"$PRETTY_NAME\"; uname -s");
      console.log(`Connected: ${sanitize(system.stdout.trim().replace("\n", " / "))}`);
      if (!system.stdout.includes("Linux")) console.log("Warning: only Linux hosts are supported.");
      const docker = await connection.exec("docker version --format '{{.Server.Version}}'");
      console.log(docker.code === 0 ? `Docker: ${sanitize(docker.stdout.trim())}` : "Docker: unavailable");
      wake = parseDetected((await connection.exec("sh -s", { input: DETECT_SCRIPT })).stdout);
    } catch (error) {
      if (!(error instanceof SshError)) throw error;
      console.log(`Connection failed: ${describeFailure(error.kind)} (${error.message})`);
    } finally {
      await connection.close();
      prompt = createPrompt();
    }

    if (!connected && !/^y/i.test(await ask("Save the host anyway? [y/N] "))) throw new Cancelled("not saved");

    if (wake) {
      console.log(`Wake-on-LAN: MAC ${wake.mac}, broadcast ${wake.broadcast}`);
    } else {
      console.log("\nWake-on-LAN details could not be detected. Leave empty to skip.");
      const mac = await askValid("MAC address: ", (answer) => (answer ? wakeSchema.shape.mac.parse(answer) : ""));
      if (mac) {
        wake = await askValid("Broadcast address (e.g. 192.168.1.255): ", (answer) =>
          wakeSchema.parse({ mac, broadcast: answer }),
        );
      }
    }

    const host = hostSchema.parse({ alias, destination, ...(wake ? { wake } : {}) });
    addHost(host);
    console.log(`\nSaved "${alias}".`);
    return host;
  } finally {
    prompt.close();
  }
}
