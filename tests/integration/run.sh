#!/usr/bin/env bash
# Runs the integration tests against a disposable privileged container with its
# own sshd and Docker daemon. Never point this at a real machine.
# Usage: tests/integration/run.sh [base image]
set -euo pipefail
cd "$(dirname "$0")/../.."
base="${1:-ubuntu:26.04}"
name="sentinel-it-$$"
work="$(mktemp -d)"
trap 'docker rm -fv "$name" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

docker build -q --build-arg BASE="$base" -t "$name" tests/integration >/dev/null
docker run -d --privileged --name "$name" -p 127.0.0.1::22 "$name" >/dev/null
port="$(docker port "$name" 22 | head -n 1 | sed 's/.*://')"

ssh-keygen -q -t ed25519 -N '' -f "$work/key"
ssh-keygen -q -t ed25519 -N '' -f "$work/wrong"
docker exec -i "$name" sh -c 'mkdir -p /home/tester/.ssh && cat > /home/tester/.ssh/authorized_keys && chown -R tester /home/tester/.ssh' < "$work/key.pub"

for _ in $(seq 60); do docker exec "$name" docker info >/dev/null 2>&1 && break; sleep 1; done
docker exec "$name" docker run -d --name sentinel-test busybox sh -c 'echo ready; exec sleep 3600' >/dev/null

echo "[127.0.0.1]:$port $(docker exec "$name" cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)" > "$work/known"
echo "[127.0.0.1]:$port $(cut -d' ' -f1,2 "$work/wrong.pub")" > "$work/changed"
: > "$work/empty"

entry() { # alias identity known_hosts
  printf 'Host %s\n HostName 127.0.0.1\n Port %s\n User tester\n IdentityFile %s\n IdentitiesOnly yes\n IdentityAgent none\n GlobalKnownHostsFile /dev/null\n UserKnownHostsFile %s\n HostKeyAlgorithms ssh-ed25519\n' \
    "$1" "$port" "$2" "$3"
}
{
  entry box "$work/key" "$work/known"
  entry box-unknown "$work/key" "$work/empty"
  entry box-changed "$work/key" "$work/changed"
  entry box-denied "$work/wrong" "$work/known"
} > "$work/ssh_config"

SENTINEL_IT_SSH_CONFIG="$work/ssh_config" SENTINEL_IT_CONTAINER="$name" bun run test:integration
