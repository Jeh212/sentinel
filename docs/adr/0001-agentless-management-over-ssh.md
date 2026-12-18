# Agentless management over SSH

For the MVP, Sentinel installs nothing of its own on a managed host: it runs commands already present there over SSH and parses their output on the client. We rejected a host-side agent because diagnosing one host at a time does not justify a second binary to distribute, upgrade, secure and keep version-compatible. The accepted costs are parsing output that varies across systems, and no history or alerting while Sentinel is closed.
