#!/usr/bin/env python3
"""Starts a built binary in a pseudo-terminal, checks the first screen, quits."""
import os, pty, select, sys, tempfile, time

binary = os.path.abspath(sys.argv[1])
config = tempfile.mkdtemp()
pid, fd = pty.fork()
if pid == 0:
    os.environ.update(TERM="xterm-256color", XDG_CONFIG_HOME=config)
    os.execv(binary, [binary])

output, sent, deadline = b"", False, time.time() + 30
while time.time() < deadline:
    if select.select([fd], [], [], 0.1)[0]:
        try:
            output += os.read(fd, 65536)
        except OSError:
            break
    if not sent and b"register" in output:
        time.sleep(0.5)
        os.write(fd, b"q")
        sent = True
    done, status = os.waitpid(pid, os.WNOHANG)
    if done:
        sys.exit(0 if sent and status == 0 else f"failed with status {status}: {output[-2000:]!r}")
os.kill(pid, 9)
sys.exit(f"timed out: {output[-2000:]!r}")
