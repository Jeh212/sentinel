# Prototype: terminal hand-over to `ssh` (throwaway)

**Question:** can OpenTUI give the terminal to `ssh`, take it back, and reuse the connection in the background?

**Run:** `npm install && npx bun main.tsx <ssh-destination>`

**Verdict: yes.** Tested on macOS with Bun 1.4.5, OpenTUI 0.9.19 and OpenSSH 10.2, in a virtual terminal against a local `sshd`: unknown host prompt, key passphrase, resize during hand-over, connection reuse, changed host key, and cleanup on quit.

To carry into the real code:

- `suspend()` and `resume()` are async: await both.
- OpenTUI removes its signal handlers while suspended. Add a `SIGINT` handler for that window, or Ctrl+C at a prompt kills the app.
- Keep the socket path short (limit of about 104 bytes, and `ssh` appends a suffix).
- Read `ssh`'s stderr with a timeout: the backgrounded master may hold the pipe open.
- A finite `ControlPersist` is the safety net if the app is killed. The real app must keep the connection in use or expect it to expire.
- A cancelled prompt exits with 130 or 255, so cancellation must not be reported as a failure of the Host.

**Not tested:** a real terminal emulator, a Linux client, password authentication, a compiled binary.
