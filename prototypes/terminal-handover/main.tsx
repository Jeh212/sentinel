/** @jsxImportSource @opentui/react */
// PROTOTYPE, throwaway. Question: can an OpenTUI app hand the terminal to `ssh`
// and take it back, then reuse that connection from the background?
// Usage: bun main.tsx <ssh-destination>
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useState } from "react";

const destination = process.argv[2];
if (!destination || destination.startsWith("-")) {
  console.error("usage: bun main.tsx <ssh-destination>");
  process.exit(2);
}

// mkdtemp creates the directory with mode 0700. Names stay short because a Unix
// socket path is limited to about 104 bytes and ssh appends a suffix to it.
const socketDir = mkdtempSync(join(tmpdir(), "sx-"));
const config = process.env.SENTINEL_SSH_CONFIG ? ["-F", process.env.SENTINEL_SSH_CONFIG] : [];
const base = ["ssh", ...config, "-S", join(socketDir, "s")];

async function run(args: string[]) {
  const child = Bun.spawn([...base, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: out.trim(), err: err.trim() };
}

const closeMaster = () => run(["-O", "exit", "--", destination]);

process.on("exit", () => {
  Bun.spawnSync([...base, "-O", "exit", "--", destination], { stdout: "ignore", stderr: "ignore" });
  rmSync(socketDir, { recursive: true, force: true });
});

const renderer = await createCliRenderer({ exitOnCtrlC: true, onDestroy: () => process.exit(0) });

/** Gives the terminal to ssh until it has authenticated and gone to the background. */
async function handOver() {
  // OpenTUI drops its signal handlers while suspended, so without this a Ctrl+C
  // at a password prompt would kill the whole app along with ssh.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  await renderer.suspend();
  try {
    process.stdout.write(`\nConnecting to ${destination} (Ctrl+C cancels)\n`);
    const child = Bun.spawn(
      [
        ...base,
        "-o", "StrictHostKeyChecking=ask",
        "-o", "ControlMaster=yes",
        // A finite persist time, so a crashed app does not leave a session open.
        "-o", "ControlPersist=60",
        "-o", "ConnectTimeout=10",
        "-fN", "--", destination,
      ],
      { stdin: "inherit", stdout: "inherit", stderr: "pipe" },
    );
    let errors = "";
    const decoder = new TextDecoder();
    const reader = child.stderr.getReader();
    // Show ssh's messages live and keep them for classification.
    const drain = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        process.stderr.write(value);
        errors += decoder.decode(value, { stream: true });
      }
    })();
    const code = await child.exited;
    // The backgrounded master may keep the pipe open: never wait for EOF forever.
    await Promise.race([drain, Bun.sleep(200)]);
    reader.cancel().catch(() => {});
    return { code, err: errors.trim() };
  } finally {
    await renderer.resume();
    process.removeListener("SIGINT", ignore);
  }
}

function App() {
  const { width, height } = useTerminalDimensions();
  const [log, setLog] = useState<string[]>([]);
  const [keys, setKeys] = useState(0);
  const [busy, setBusy] = useState(false);
  const add = (line: string) => setLog((previous) => [...previous, line].slice(-8));

  async function act(action: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    try {
      add(await action());
    } catch (error) {
      add(`error: ${error}`);
    } finally {
      setBusy(false);
    }
  }

  useKeyboard((key) => {
    setKeys((count) => count + 1);
    if (key.name === "q") renderer.destroy();
    if (key.name === "c")
      act(async () => {
        const result = await handOver();
        return `handover exit=${result.code} ${result.err.split("\n").at(-1) ?? ""}`;
      });
    if (key.name === "r")
      act(async () => {
        const result = await run(["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ControlMaster=no", "--", destination, "uname -sn; uptime"]);
        return `remote exit=${result.code} ${result.out || result.err}`;
      });
    if (key.name === "m")
      act(async () => {
        const result = await run(["-O", "check", "--", destination]);
        return `master exit=${result.code} ${result.err}`;
      });
    if (key.name === "x")
      act(async () => `close exit=${(await closeMaster()).code}`);
  });

  return (
    <box flexDirection="column" padding={1}>
      <text>PROTOTYPE terminal handover: {destination}</text>
      <text>size {width}x{height}  keys {keys}  {busy ? "busy" : "idle"}</text>
      <text>c connect  r remote command  m master status  x close  q quit</text>
      {log.map((line, index) => (
        <text key={index}>{line}</text>
      ))}
    </box>
  );
}

createRoot(renderer).render(<App />);
