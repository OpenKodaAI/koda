# The remote computer of `Dockerfile` with musl instead of glibc (L29 AC 18). Alpine 3.20 gets no
# more changes, so its packages stay the ones that this image was made with.
FROM alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc

RUN set -eu; \
    apk add --no-cache \
      openssh-server openssh-keygen openssh-sftp-server bash fish tcsh git tmux procps iproute2 bubblewrap socat xz curl; \
    rm -f /etc/ssh/ssh_host_*; \
    mkdir -p /run/sshd; \
    [ -e /bin/csh ] || ln -s /bin/tcsh /bin/csh; \
    for one in dev:/bin/sh bash:/bin/bash fish:/usr/bin/fish csh:/bin/csh other:/bin/sh; do \
      user=${one%%:*}; \
      adduser -D -s "${one#*:}" "$user"; \
      install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"; \
      : "a password of * lets a key in and no password"; \
      sed -i "s|^$user:[^:]*:|$user:*:|" /etc/shadow; \
    done

COPY sshd_config /etc/ssh/sshd_config
# The sshd of Alpine is built without PAM, and its programs lie elsewhere.
RUN sed -i -e '/^UsePAM/d' -e 's|/usr/lib/openssh/|/usr/lib/ssh/|' /etc/ssh/sshd_config; \
    test -x "$(sed -n 's/^Subsystem sftp *//p' /etc/ssh/sshd_config)"
CMD ["sleep", "infinity"]
