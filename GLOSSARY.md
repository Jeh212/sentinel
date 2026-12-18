# Sentinel

A terminal application for monitoring and administering a person's own machines remotely.

## Language

**Host**:
A remote machine the user has registered in order to manage it.
_Avoid_: Server, node, target

**Host Alias**:
The unique, user-chosen name that identifies a Host in Sentinel.
_Avoid_: Hostname, shell alias

**SSH Destination**:
What identifies how to reach a Host over SSH: either an entry in the user's SSH configuration, or a user and address. Each Host has exactly one.
_Avoid_: Connection Profile, SSH alias

**Wake Relay**:
An always-on Host in the same local network as another Host, which sends it the wake signal.
_Avoid_: Proxy, gateway, jump host

**Unreachable**:
The condition of a Host that Sentinel cannot connect to over the network. It says nothing about whether the Host is powered on.
_Avoid_: Offline, down, powered off

**Unavailable**:
Said of a metric or capability that cannot be read on a Host. It is not a condition of the connection.
_Avoid_: Zero, not supported, offline
