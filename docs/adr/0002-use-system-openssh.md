# Use the system OpenSSH client

Sentinel reaches hosts by running the installed `ssh` binary as a subprocess instead of using a JavaScript SSH library, so that `~/.ssh/config`, the SSH agent, jump hosts, `known_hosts` and VPN setups behave as they already do in the user's terminal, and Sentinel never reads private keys or reimplements host verification. The accepted costs are classifying failures from `stderr` (most client-side errors share exit code 255), handing the terminal to `ssh` for any interactive prompt, and depending on the installed OpenSSH version.
