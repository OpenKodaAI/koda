# Compiles the native modules of the Core bundle for Linux hosts (L29 §5.6). Debian 11 has glibc
# 2.31, the oldest that Koda supports. The packages come from one day of the Debian archive: the day
# after its support ended, so they are the last ones and do not change.
FROM debian:11-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd
RUN set -eu; \
    day=20260901T000000Z; \
    { echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$day bullseye main"; \
      echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$day bullseye-security main"; \
    } > /etc/apt/sources.list; \
    apt-get -o Acquire::Retries=5 update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends build-essential patchelf python3; \
    rm -rf /var/lib/apt/lists/*
