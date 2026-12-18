#!/usr/bin/env python3
"""Starts a built binary in a pseudo-terminal, checks the first screen, quits."""
import os, pty, select, sys, tempfile, time

binary = os.path.abspath(sys.argv[1])
config = tempfile.mkdtemp()
pid, fd = pty.fork()
if pid == 0:
    os.environ.update(TERM="xterm-256color", XDG_CONFIG_HOME=config)
    os.execv(binary, [binary])

output, sent, status, deadline = b"", False, None, time.time() + 30
while time.time() < deadline and status is None:
    closed = False
    if select.select([fd], [], [], 0.1)[0]:
        try:
            output += os.read(fd, 65536)
        except OSError:  # Linux reports a finished child as a read error
            closed = True
    if not sent and b"register" in output:
        time.sleep(0.5)
        os.write(fd, b"q")
        sent = True
    done, code = os.waitpid(pid, 0 if closed else os.WNOHANG)
    if done:
        status = os.waitstatus_to_exitcode(code)

if status is None:
    os.kill(pid, 9)
    sys.exit(f"timed out: {output[-2000:]!r}")
if not sent or status != 0:
    sys.exit(f"failed with status {status}: {output[-2000:]!r}")
print("the binary started, drew the first screen and quit")
