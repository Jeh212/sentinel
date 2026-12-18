ARG BASE=ubuntu:26.04
FROM ${BASE}
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server docker.io iptables iproute2 procps ca-certificates \
 && (DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends docker-cli || true) \
 && useradd -m -s /bin/bash -G docker tester && usermod -p '*' tester \
 && mkdir -p /run/sshd && ssh-keygen -A
CMD ["sh", "-c", "dockerd --storage-driver=vfs >/var/log/dockerd.log 2>&1 & exec /usr/sbin/sshd -D -e"]
