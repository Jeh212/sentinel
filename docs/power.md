# Power management

Sentinel can wake, shut down, restart and suspend registered Linux hosts.
Nothing is installed on them.

## Wake-on-LAN prerequisites

- A wired Ethernet connection. Wake over Wi-Fi is not supported.
- Hardware and firmware support. Not every machine has it.
- Standby power to the network card while the machine is off.

### BIOS/UEFI

Enable "Wake on LAN", "Power On By PCI-E" or similar, and disable "ErP" or
"deep sleep". Names vary by vendor. Sentinel cannot change these settings.

### Operating system

`sentinel power setup <alias>` lists the wired interfaces, can show
`ethtool` output and, with your approval, enables Magic Packet wake. By hand,
with NetworkManager:

```sh
sudo nmcli connection modify "<connection>" 802-3-ethernet.wake-on-lan magic
sudo ethtool -s <interface> wol g
sudo ethtool <interface> | grep Wake-on     # "g" means enabled
```

With systemd-networkd, add `WakeOnLan=magic` to the `[Link]` section of a
`.link` file for the interface. Without either, run the `ethtool -s` command
from a boot script. Reboot once and check that the setting is still there.

## Direct and relay wake

The magic packet is a local broadcast. It normally does not cross routers or
VPNs, and a powered-off machine runs neither SSH nor Tailscale.

| Where you are | What Sentinel does |
|---|---|
| On the host's network | sends the packet itself (and also through the relay, if one is set) |
| Elsewhere, relay configured | connects to the relay over SSH and sends it from there |
| Elsewhere, no relay | sends it anyway and warns that it will probably not arrive |

"On the host's network" means this computer has an interface with the same
broadcast address. Another network using the same address range looks the same,
and guest or isolated Wi-Fi may drop broadcasts.

### Wake relay

A relay is an always-on Linux (or macOS) device in the host's network, such as
a Raspberry Pi, with SSH and `python3`. Register it like any host, then choose
it in `sentinel power setup <alias>`. It must not be the machine it wakes, nor
be reached through it (for example with `ProxyJump`). Reach it from outside
however you already do; Tailscale works and is optional. Routers work only if
they offer SSH with `python3`.

Do not forward the Wake-on-LAN port from the internet, and do not expose your
router's administration to it.

## Shutdown, restart and suspend

These use `systemctl` through your SSH connection and need systemd-logind.
`sentinel power status <alias>` shows what a host offers. Servers often cannot
suspend.

When authorization is needed, the terminal is handed to `ssh` and you type the
password into `sudo` itself. Sentinel never sees or stores it.

`power setup` can instead install `/etc/polkit-1/rules.d/49-sentinel-power.rules`,
which lets your user do these three operations, and nothing else, without a
password. Anyone with access to that SSH account can then power the machine
off. Delete the file to revoke it. Open programs holding a shutdown inhibitor
can still block the operation.

A shutdown is reported complete when the host accepts it and stops answering;
whether it is physically off cannot be confirmed. A restart is complete when the
host answers with a new boot id. **Without a relay, a machine you shut down from
outside its network cannot be woken from there.**

## Commands

| Command | Does |
|---|---|
| `sentinel power setup <alias>` | interactive configuration |
| `sentinel power status <alias>` | availability and operations (exit 1 if unreachable) |
| `sentinel power doctor <alias>` | read-only checks (exit 1 if one fails) |
| `sentinel power on <alias>`, `sentinel wake <alias>` | wake and wait for SSH |
| `sentinel power off\|restart\|suspend <alias>` | after confirmation in a terminal |

Exit codes: `0` done, `1` failed, `2` wrong usage, `3` timed out, `130`
cancelled. Ctrl+C stops waiting; it cannot take back a request already sent.

In the interface, open a host and press `3`. Pick an action with the arrows and
`enter`, or click it; `o`, `p`, `r`, `z`, `u` and `d` are shortcuts. `esc` cancels a
running operation.

## Configuration

```json
{
  "alias": "homelab",
  "destination": { "type": "config", "name": "homelab" },
  "wake": { "mac": "aa:bb:cc:dd:ee:ff", "broadcast": "192.168.1.255", "port": 9, "relay": "pi" },
  "power": { "bootTimeoutSeconds": 180, "shutdownTimeoutSeconds": 90, "operations": ["shutdown", "restart"] }
}
```

`relay` and `power` are optional. `operations` limits what Sentinel offers. Set
`broadcast` by hand if it could not be detected.

## Troubleshooting

| Symptom | Check |
|---|---|
| Signal sent, nothing happens | BIOS setting, `Wake-on: g` after a full shutdown, cable and link lights |
| Works after suspend, not after shutdown | "ErP" or "deep sleep" in the BIOS |
| Stops working after a reboot | the setting is not persistent |
| Works at home only | you need a relay |
| "relay unavailable" | `sentinel status <relay>`; is `python3` installed? |
| "not authorized" | your user needs `sudo`, or the rule |

Run `sentinel power doctor <alias>` while the host is on.
