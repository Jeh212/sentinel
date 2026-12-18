# Discovery decisions

Only decisions explicitly approved by the maintainer are recorded here.

## Approved

1. **Primary job of the MVP:** diagnose and act on one host at a time. Multiple hosts can be registered, but the TUI connects to one at a time. No fleet-wide metrics dashboard.
2. **Agentless MVP:** see [ADR-0001](adr/0001-agentless-management-over-ssh.md).
3. **Managed hosts:** Linux only. Officially supported: Ubuntu LTS and Debian stable.
4. **Client platforms:** macOS and Linux are the official MVP clients.
5. **SSH transport:** see [ADR-0002](adr/0002-use-system-openssh.md).
6. **Host registration:** each Host has a Host Alias and exactly one SSH Destination (terms in [GLOSSARY.md](../GLOSSARY.md)), with optional port and identity file path for a user-and-address destination. No separate Connection Profile. Sentinel never writes to `~/.ssh/config`.
7. **MVP container actions:** view logs, start, stop and restart existing containers. Stop and restart require confirmation showing the container and the Host Alias. No removal of containers, images or volumes, no Compose grouping, no interactive container shell, no process termination, and no power management other than Wake-on-LAN (see 19).
8. **MVP metrics:** total CPU usage, load average, RAM and swap, usage per filesystem, uptime, hostname, OS version, and CPU and memory per container. Refreshed only while the screen is open, with no history stored on disk. A metric that cannot be read is shown as unavailable, never as zero.
9. **Stack:** see [ADR-0003](adr/0003-typescript-bun-opentui-react.md).
10. **Configuration:** a JSON file at `~/.config/sentinel/config.json` on macOS and Linux, honouring `XDG_CONFIG_HOME`, validated with Zod. It carries a schema version; an invalid file produces an error and is never overwritten; writes are atomic with owner-only permissions; a copy is kept before any schema migration; it never contains passwords or private keys, only an identity file path when given.
11. **Authentication and host verification:** background connections are non-interactive and require an already known host. On first access, or when a credential is needed, the TUI suspends and `ssh` takes over the terminal to open a `ControlMaster` connection that the TUI reuses, with its socket in a private directory, closed on exit. Sentinel never sees or stores passwords or passphrases; password authentication works this way, though keys are recommended. A changed host key refuses the connection, with no option in Sentinel to accept it or edit `known_hosts`. Host key verification stays on even if the user's SSH configuration disables it.
12. **TUI navigation:** the Hosts list is the start screen; inside a Host, `Overview` and `Containers` tabs; logs open full screen. Arrows or `j`/`k` move, `Enter` opens, `Esc` goes back, `1`/`2` switch tabs, `/` filters, `q` quits, and a footer lists the actions. No command palette in the MVP.
13. **Distribution:** standalone binaries with SHA-256 checksums on GitHub Releases, built by GitHub Actions from semantic-version tags. Clients: macOS and Linux (glibc only) on `arm64` and `x86_64`. Managed hosts: `x86_64` and `arm64`. A binary that cannot be run-tested on its own OS and architecture is dropped. No Homebrew, npm package, auto-update, or Apple signing and notarization in the first release.
14. **Disconnection:** the last data stays on screen, dimmed and timestamped, while Sentinel reconnects with increasing, capped intervals. Connection states are `connecting`, `connected`, `unreachable` and `authentication failed`; a changed host key is its own error, and a Host is never reported as powered off. Only network drops are retried. Actions are blocked unless `connected`, and none is queued or repeated automatically. An action interrupted by a drop is reported as unknown, then the real container state is shown. Leaving a screen or the app terminates its `ssh` processes.
15. **Testing:** automated tests never need a real machine: unit tests (parsing from recorded output, configuration, error classification, connection states), TUI tests with OpenTUI's test renderer including confirmations, and integration tests against disposable containers running `sshd` on Ubuntu LTS and Debian stable, with container actions run against an isolated throwaway Docker daemon in CI. A real host is used only for manual pre-release checks, with actions limited to a container created for that purpose and no existing container touched.
16. **License:** MIT.
17. **Product name:** Sentinel, replacing the tentative OpsDeck. The configuration directory in decision 10 follows the name.
18. **CLI commands:** `sentinel`, `sentinel <alias>`, `sentinel connect <alias>`, `sentinel hosts`, `sentinel hosts add`, `sentinel hosts remove <alias>`, `sentinel status <alias>`, `sentinel ssh <alias>` and `sentinel wake <alias>`.
19. **Wake-on-LAN is in the MVP:** powering on a Host remotely is a core reason for the product (revises decision 7).
20. **Wake behaviour:** the magic packet is sent directly from the client, guaranteed only on the same local network. MAC and broadcast address are captured at registration or entered by hand; destination address and port are editable, so router forwarding may be used without any guarantee. After sending, Sentinel tries to connect and reports no response if none comes, never that the Host is off. No Wake Relay in the MVP.
21. **Host Alias format:** lowercase letters, digits and hyphens, starting with a letter or digit. Reserved: `connect`, `hosts`, `status`, `ssh`, `wake`, `help`, `version`, `config`, `update`, `doctor`, `logs`.
22. **First vertical slice:** register a Host, connect, show the Overview metrics and handle disconnection, preceded by the terminal hand-over prototype. Then containers and logs, container actions, wake, and release packaging.
23. **No confirmation** for starting a container or sending a wake.
24. **`sentinel status <alias>`** tests the connection once, prints the state and exits.
25. **Logs** open with the latest lines and follow live; control sequences are stripped and content is never written to disk.
26. **Documentation** starts with the README (installation, first host, security, wake) and grows as needed.
27. Discovery approved; implementation of the first slice authorised, starting with the terminal prototype.

28. **Remote Power Management scope** (maintainer request; revises decisions 7 and 20): Wake-on-LAN directly or through a Wake Relay, shutdown, restart, suspend, diagnostics and a setup wizard. Plan approved; built with no physical relay available, so relay wake is verified only in simulation.
29. **Privileges for power operations:** see [ADR-0004](adr/0004-privileges-for-power-operations.md).
30. **Interface follow-ups** (maintainer requests): power actions are a selectable list whose confirmation starts on No; a host that does not answer offers to be powered on; work in progress shows a spinner.

## Unresolved

- Waking a real Host has not succeeded yet; see [TODO.md](TODO.md).
- Waking from outside the local network needs an always-on relay device.
- Hosts need Wake-on-LAN enabled on the Host and in firmware; to be covered by documentation.
- Terminal hand-over verified on macOS in a virtual terminal (notes on the `prototype/terminal-handover` branch); a real terminal emulator and a Linux client are still untested.
