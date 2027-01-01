# A remote computer for the tests of hosts (L28 §5.3, R4469, R4470): OpenSSH on Debian 11, which has
# the oldest glibc that the host bundle supports. The packages come from one day of the Debian
# archive, so the image does not change with time. It runs without a network.
FROM debian:11-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd AS host

RUN set -eu; \
    day=20260601T000000Z; \
    { echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$day bullseye main"; \
      echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$day bullseye-security main"; \
      : "the oldest Git that Koda works with (L20 §5.1) is newer than the one of Debian 11"; \
      echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20240601T000000Z bullseye-backports main"; \
    } > /etc/apt/sources.list; \
    apt-get -o Acquire::Retries=5 update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server bash fish csh git/bullseye-backports git-man/bullseye-backports tmux procps iproute2 bubblewrap socat xz-utils; \
    rm -rf /var/lib/apt/lists/*; \
    rm -f /etc/ssh/ssh_host_*; \
    mkdir -p /run/sshd; \
    : "one user for each login shell of L24b AC 7"; \
    useradd -m -s /bin/sh dev; \
    useradd -m -s /bin/bash bash; \
    useradd -m -s /usr/bin/fish fish; \
    useradd -m -s /bin/csh csh; \
    useradd -m -s /bin/sh other; \
    for user in dev bash fish csh other; do \
      install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"; \
      : "a password of * lets a key in and no password"; \
      usermod -p '*' "$user"; \
    done

COPY sshd_config /etc/ssh/sshd_config
CMD ["sleep", "infinity"]

# The same computer with an init that restarts and starts services (R4488).
FROM host AS systemd
RUN set -eu; \
    apt-get -o Acquire::Retries=5 update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      systemd dbus dbus-user-session libpam-systemd; \
    rm -rf /var/lib/apt/lists/*; \
    systemctl mask systemd-udevd.service systemd-firstboot.service getty.target; \
    systemctl disable ssh.service
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
