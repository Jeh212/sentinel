# To-do

Replace `<alias>` with your host alias and `<interface>` with its wired
interface (`ip -br link`).

## 1. Make Wake-on-LAN work (at the machine)

Where it stands: the signal is sent from the same network, the saved MAC is
right and the network port light stays on while off, but the machine did not
wake. The cause is not confirmed.

- [ ] Power the machine on with its button and enter the BIOS/UEFI (`Del`).
- [ ] Enable the wake option. On MSI boards it is usually
      `Settings > Advanced > Wake Up Event Setup > Resume By PCI-E Device`.
- [ ] Disable `ErP Ready` under `Settings > Advanced > Power Management Setup`.
- [ ] In Ubuntu, make the setting persistent and check it:
      `sudo nmcli connection modify "$(nmcli -g GENERAL.CONNECTION device show <interface>)" 802-3-ethernet.wake-on-lan magic`
      then `sudo ethtool <interface> | grep Wake-on` (expect `Wake-on: g`).
- [ ] Reboot and check `Wake-on: g` again.
- [ ] With the machine **on**, check that a packet from your computer arrives.
      On the machine: `sudo tcpdump -ni <interface> udp port 9 or udp port 7`.
      On your computer: `sentinel wake <alias>` sends nothing to a host that
      already answers, so use any Wake-on-LAN tool with the same MAC.
- [ ] `sentinel power off <alias>`, then `sentinel wake <alias>`.
- [ ] If it still fails: try `shutdown` from the machine itself, then try from a
      wired computer to rule out the Wi-Fi to cable path.

## 2. Verify what was never run for real

- [ ] `sentinel power restart <alias>` (sudo password, then comes back).
- [ ] Start, stop and restart on a real container that may safely go down (CI
      already covers a throwaway one).
- [ ] Check the screens in your own terminal, including a mouse click on a
      power action.
- [ ] Unplug the network briefly and watch it reconnect.
- [ ] Run Sentinel from a Linux client.

## 3. Publish

- [ ] Get CI green, including the integration tests.
- [ ] Review and merge the pull request.
- [ ] Tag `v0.1.0` to publish binaries (this makes them public).

## 4. Later

- [ ] Choose an always-on device as wake relay (to wake from outside).
- [ ] Homebrew tap.
- [ ] A way to edit a registered host without editing the file.
