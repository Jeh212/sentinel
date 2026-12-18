# Sentinel

A keyboard-driven terminal interface to monitor and control your own Linux
machines over SSH: metrics, Docker containers and power. Nothing is installed on
the managed machine.

![Overview of a host](docs/images/overview.svg)

> **Status:** early development, no published release yet. See
> [what is verified](#status-and-limitations) before relying on it.

## Screenshots

| Hosts | Containers |
|---|---|
| ![List of hosts](docs/images/hosts.svg) | ![Docker containers](docs/images/containers.svg) |
| **Logs** | **Power** |
| ![Container logs](docs/images/logs.svg) | ![Power actions](docs/images/power.svg) |

When a host does not answer, powering it on is one key away:

![A host that does not answer](docs/images/offline.svg)

The screenshots are rendered from the real interface with made-up data.

## Features

- Register several hosts and open one at a time.
- CPU, load, memory, swap, filesystems and uptime.
- Docker containers: state, health, CPU, memory, logs, start, stop, restart.
- Wake-on-LAN (direct or through a relay), shutdown, restart and suspend.
- Keeps the last reading on screen and reconnects when the network drops.
- Uses your existing SSH setup, including jump hosts and VPNs such as Tailscale.

| Runs on | Manages |
|---|---|
| macOS, Linux (glibc), `arm64` and `x86_64` | Linux, `arm64` and `x86_64`; Ubuntu LTS and Debian stable are the targets |

## Install

You need the OpenSSH client (`ssh`), [Git](https://git-scm.com) and
[Bun](https://bun.com/docs/installation) 1.4 or later (only to build).

```sh
git clone https://github.com/Jeh212/sentinel.git
cd sentinel
bun install
bun run build
mkdir -p ~/.local/bin
install -m 755 dist/sentinel ~/.local/bin/sentinel
sentinel version
```

If the last command says `command not found`, add the directory to your `PATH`
(`echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`, then open a new
terminal; use `~/.bashrc` with bash).

**Upgrade:** `git pull && bun install && bun run build`, then run the `install`
line again. **Uninstall:** `rm ~/.local/bin/sentinel` and, to drop your data,
`rm -r ~/.config/sentinel ~/.local/state/sentinel`.

## Quick start

1. Check that SSH works: `ssh user@your-machine`. Keys are recommended
   (`ssh-keygen -t ed25519`, then `ssh-copy-id user@your-machine`).
2. `sentinel hosts add` — choose an alias, then a `Host` entry of
   `~/.ssh/config` or `user@address`. `ssh` itself asks you to confirm a new
   host key or to type a passphrase.
3. `sentinel`, then `enter` on the host.

An entry in `~/.ssh/config` looks like this; Sentinel reads it and never writes
to it:

```
Host homelab
  HostName 192.168.1.10
  User me
  IdentityFile ~/.ssh/id_ed25519
```

## Commands

| Command | Does |
|---|---|
| `sentinel` | list of hosts |
| `sentinel <alias>`, `sentinel connect <alias>` | open a host |
| `sentinel hosts` | list registered hosts |
| `sentinel hosts add` | register a host |
| `sentinel hosts remove <alias>` | remove it from Sentinel only |
| `sentinel status <alias>` | test the connection (exit code 0 when connected) |
| `sentinel ssh <alias>` | open an SSH session |
| `sentinel wake <alias>` | wake and wait for an answer |
| `sentinel power setup\|status\|doctor <alias>` | configure, inspect, diagnose |
| `sentinel power on\|off\|restart\|suspend <alias>` | power actions |
| `sentinel version`, `sentinel help` | |

Optional shell alias, for a host you open often:
`echo "alias hl='sentinel homelab'" >> ~/.zshrc`.

## Keys

| Where | Keys |
|---|---|
| Everywhere | arrows or `j`/`k` move, `esc` back, `q` quit |
| Hosts | `enter` open, `a` add, `d` remove, `w` wake, `/` filter |
| Host | `1` overview, `2` containers, `3` power, `c` reconnect, `o` power on when unreachable |
| Containers | `enter` logs, `s` start, `x` stop, `r` restart, `/` filter |
| Logs | `j`/`k`, page up/down, `g` oldest, `G` follow |
| Power | `enter` run the selected action, or `o` `p` `r` `z` `u` `d` |

Stopping or restarting a container, and shutting down, restarting or suspending
a host, ask for confirmation.

## Docker permissions

Your user on the host must be able to run `docker` without `sudo`, usually by
being in the `docker` group. **That group is equivalent to root access.**
Without it, containers are shown as unavailable.

## Power management

Run `sentinel power setup <alias>` while the machine is on. Waking it needs
support in its BIOS/UEFI and network card, and your computer must be on the same
local network or use a wake relay. Read [docs/power.md](docs/power.md).

## Configuration

`~/.config/sentinel/config.json`, or under `XDG_CONFIG_HOME`:

```json
{
  "schemaVersion": 2,
  "hosts": [
    { "alias": "homelab", "destination": { "type": "config", "name": "homelab" } },
    {
      "alias": "pi",
      "destination": { "type": "address", "user": "me", "host": "192.168.1.20", "port": 22, "identityFile": "~/.ssh/id_ed25519" },
      "wake": { "mac": "aa:bb:cc:dd:ee:ff", "broadcast": "192.168.1.255", "port": 9 }
    }
  ]
}
```

Aliases use lowercase letters, digits and hyphens. Command names are reserved.
An invalid file is reported and left untouched.

## Security

- Uses your `ssh`, keys, agent and `known_hosts`. No passwords or private keys
  are stored.
- Host key verification stays on even if your SSH configuration turns it off.
- Agent, X11 and port forwarding are disabled on Sentinel's connections.
- `sudo` passwords are typed into `sudo` itself.
- Text coming from a host is stripped of terminal control sequences. Logs are
  never written to disk.

## Troubleshooting

| Problem | What to do |
|---|---|
| `authentication failed` | `sentinel ssh <alias>` must work; load your key with `ssh-add` |
| `unknown host key` | open the host and confirm the fingerprint when `ssh` asks |
| `HOST KEY CHANGED` | verify the machine before editing `known_hosts` yourself |
| `unreachable` | check network or VPN; it does not mean the machine is off |
| Containers unavailable | see Docker permissions |
| Wake does nothing | `sentinel power doctor <alias>`, then [docs/power.md](docs/power.md#troubleshooting) |

## Status and limitations

Verified: metrics, container listing and logs against an Ubuntu host from a
macOS client; container start/stop/restart and the connection against disposable
Ubuntu and Debian containers in CI; power orchestration and the interface with
simulated hosts.

**Not yet verified on real hardware:** waking, shutting down or restarting a
machine, a wake relay, a Linux client used by a person.
Open items are in [docs/TODO.md](docs/TODO.md).

Not included: fleet dashboard, metric history, Compose grouping, container
shell, process management, GPU metrics.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md). [MIT](LICENSE).
