import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Destination } from "../config/schema.ts";
import { sanitize } from "../text.ts";
import { SshError, classify, lastLine } from "./errors.ts";

export type ExecResult = { code: number; stdout: string; stderr: string };
export type ExecOptions = { input?: string; signal?: AbortSignal; timeoutMs?: number };

/** Options every ssh call gets, so that the user's SSH config cannot add side effects. */
const COMMON = [
  "-o", "ConnectTimeout=10",
  "-o", "ServerAliveInterval=5",
  "-o", "ServerAliveCountMax=3",
  "-o", "ClearAllForwardings=yes",
  "-o", "ForwardAgent=no",
  "-o", "ForwardX11=no",
  "-o", "PermitLocalCommand=no",
  "-o", "RemoteCommand=none",
];
const BACKGROUND = [...COMMON, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "RequestTTY=no"];

let socketDir: string | undefined;
let sockets = 0;
const open = new Set<Connection>();

process.on("exit", () => {
  for (const connection of open) connection.closeSync();
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

function nextSocket(): string {
  // mkdtemp creates the directory with mode 0700. Names stay short because a Unix
  // socket path is limited to about 104 bytes and ssh appends a suffix to it.
  socketDir ??= mkdtempSync(join(tmpdir(), "sx-"));
  return join(socketDir, String(sockets++));
}

export class Connection {
  private readonly socket = nextSocket();
  private readonly prefix: string[];
  private readonly target: string[];

  constructor(destination: Destination, configFile = process.env.SENTINEL_SSH_CONFIG) {
    this.prefix = ["ssh", ...(configFile ? ["-F", configFile] : [])];
    if (destination.type === "config") {
      this.target = ["--", destination.name];
    } else {
      this.target = [
        ...(destination.port ? ["-p", String(destination.port)] : []),
        ...(destination.identityFile ? ["-i", destination.identityFile] : []),
        "-l", destination.user,
        "--", destination.host,
      ];
    }
    open.add(this);
  }

  private argv(options: string[], command: string[] = []): string[] {
    return [...this.prefix, "-S", this.socket, ...options, ...this.target, ...command];
  }

  private async isOpen(): Promise<boolean> {
    return (await this.spawn(this.argv(["-O", "check"]))).code === 0;
  }

  /** Opens the shared master connection without ever prompting. Throws SshError. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (await this.isOpen()) return;
    const { code, stderr } = await this.startMaster(BACKGROUND, "ignore", signal);
    if (code !== 0) throw new SshError(classify(stderr), sanitize(lastLine(stderr)));
  }

  /**
   * Opens the master connection with ssh in control of the terminal, so it can
   * ask about a new host key or for a passphrase. The caller must have released
   * the terminal first.
   */
  async connectInteractive(): Promise<void> {
    if (await this.isOpen()) return;
    const ignore = () => {};
    // Ctrl+C at a prompt must cancel ssh only, not Sentinel.
    process.on("SIGINT", ignore);
    try {
      const { code, stderr } = await this.startMaster([...COMMON, "-o", "StrictHostKeyChecking=ask"], "inherit");
      if (code !== 0) {
        const cancelled = code === 130 || stderr.trim() === "";
        throw new SshError(cancelled ? "auth" : classify(stderr), cancelled ? "cancelled" : sanitize(lastLine(stderr)));
      }
    } finally {
      process.removeListener("SIGINT", ignore);
    }
  }

  private async startMaster(options: string[], terminal: "inherit" | "ignore", signal?: AbortSignal) {
    // A socket left behind by a dead master would make ssh skip multiplexing and
    // stay in the background forever.
    rmSync(this.socket, { force: true });
    open.add(this);
    const child = Bun.spawn(
      // A finite persist time, so a killed Sentinel does not leave a session open.
      this.argv([...options, "-o", "ControlMaster=yes", "-o", "ControlPersist=60", "-fN"]),
      { stdin: terminal, stdout: terminal, stderr: "pipe", signal },
    );
    let stderr = "";
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();
    const drain = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (terminal === "inherit") process.stderr.write(value);
        stderr += decoder.decode(value, { stream: true });
      }
    })().catch(() => {});
    const code = await child.exited;
    // The backgrounded master may keep the pipe open: never wait for EOF forever.
    await Promise.race([drain, Bun.sleep(200)]);
    reader.cancel().catch(() => {});
    return { code, stderr };
  }

  private async spawn(argv: string[], { input, signal, timeoutMs = 20_000 }: ExecOptions = {}): Promise<ExecResult> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const child = Bun.spawn(argv, {
      stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
      stdout: "pipe",
      stderr: "pipe",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (timeout.aborted) throw new SshError("unreachable", "the command timed out");
    return { code, stdout, stderr };
  }

  /**
   * Runs a command on the host. A non-zero exit of the command itself is
   * returned; a failure of the connection is thrown as SshError.
   */
  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const result = await this.spawn(this.argv([...BACKGROUND, "-o", "ControlMaster=no"], [command]), options);
    options.signal?.throwIfAborted();
    // A signal death (code >= 128) of the local client also means the link failed.
    if (result.code === 255 || result.code >= 128) {
      throw new SshError(classify(result.stderr), sanitize(lastLine(result.stderr)) || "connection lost");
    }
    return result;
  }

  /** Follows the output of a command, line by line, until aborted or ended. */
  async stream(command: string, onLine: (line: string) => void, signal: AbortSignal): Promise<void> {
    const child = Bun.spawn(this.argv([...BACKGROUND, "-o", "ControlMaster=no"], [command]), {
      // Held open on purpose: the remote side stops when this closes.
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      signal,
    });
    const errors = new Response(child.stderr).text();
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      // Never buffer an endless line.
      if (pending.length > 10_000) {
        lines.push(pending);
        pending = "";
      }
      for (const line of lines) onLine(line);
    }
    if (pending) onLine(pending);
    const code = await child.exited;
    if (!signal.aborted && code === 255) {
      const stderr = await errors;
      throw new SshError(classify(stderr), sanitize(lastLine(stderr)));
    }
  }

  /**
   * Runs a command with a terminal, so that sudo can ask for the password
   * itself. The caller must have released the terminal first.
   */
  async runInteractive(command: string): Promise<number> {
    const ignore = () => {};
    process.on("SIGINT", ignore);
    try {
      const options = [...COMMON, "-o", "StrictHostKeyChecking=ask", "-o", "ControlMaster=no", "-t"];
      const child = Bun.spawn(this.argv(options, [command]), { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      return await child.exited;
    } finally {
      process.removeListener("SIGINT", ignore);
    }
  }

  /** Argv of a normal interactive session, with host verification kept on. */
  shellArgv(): string[] {
    return [...this.prefix, "-o", "StrictHostKeyChecking=ask", ...this.target];
  }

  async close(): Promise<void> {
    open.delete(this);
    await this.spawn(this.argv(["-O", "exit"])).catch(() => {});
  }

  closeSync(): void {
    Bun.spawnSync(this.argv(["-O", "exit"]), { stdout: "ignore", stderr: "ignore", timeout: 3000 });
  }
}
