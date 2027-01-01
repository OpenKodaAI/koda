#!/bin/bash
set -euo pipefail
test "$(uname -s)" = Linux
test "$(id -u)" -gt 0
test -x /usr/sbin/sshd
test -d /usr/lib/openssh
test -x "$(command -v ssh-keygen)"
test -x "$(command -v bwrap)"
test -x "$(command -v node)"
test -d /lib/terminfo
KODA_TEST_TMUX=${KODA_TEST_TMUX:-}
payload=()
if test -n "$KODA_TEST_TMUX"; then
  test -x "$KODA_TEST_TMUX/bin/tmux"
  payload=(--ro-bind "$KODA_TEST_TMUX" /fixture)
else
  command -v tmux >/dev/null
fi
test -d src/core
test -f vitest.config.ts
test -f node_modules/vitest/vitest.mjs
mkdir -p node_modules/.vite node_modules/.vite-temp
inputs=()
for name in src test scripts resources/catalogue/integrations.json package.json tsconfig*.json vitest.config.ts vite.shared.ts; do
  inputs+=(--ro-bind "$PWD/$name" "/snapshot/$name")
done
inner=$(cat <<'KODA_CHILD'
set -euo pipefail
test "$(id -u)" -gt 0
umask 077
mkdir -p /run/sshd /etc/ssh "$HOME/.ssh" /tmp/config
printf 'fixture:x:%s:%s:Fixture:/tmp/peer:/bin/bash\nsshd:x:998:998:sshd:/run/sshd:/bin/false\n' "$(id -u)" "$(id -g)" > /etc/passwd
printf 'fixture:x:%s:\n' "$(id -g)" > /etc/group
printf 'passwd: files\ngroup: files\nhosts: files\n' > /etc/nsswitch.conf
printf '127.0.0.1 localhost forge.invalid\n' > /etc/hosts
test "$(id -un)" = fixture
interfaces=$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ')
test "$interfaces" = lo
echo "Only loopback is present."
if test -x /fixture/bin/tmux; then
  echo '/fixture/lib/'"$(uname -m)"'-linux-gnu' > /etc/ld.so.conf
  ldconfig -X -C /etc/ld.so.cache
fi
tmux -V
for role in host client; do
  ssh-keygen -q -t ed25519 -N '' -f "/tmp/config/$role"
done
{
  printf '[forge.invalid]:2222 '
  cat /tmp/config/host.pub
} > /tmp/config/pinned
cat >/tmp/config/peer <<'CONFIG'
Port 2222
ListenAddress 127.0.0.1
HostKey /tmp/config/host
AuthorizedKeysFile /tmp/config/client.pub
PidFile /tmp/config/daemon.pid
AllowUsers fixture
UsePAM no
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowAgentForwarding no
AllowTcpForwarding no
X11Forwarding no
PermitTunnel no
PrintMotd no
SetEnv PATH=/fixture/bin:/tools:/usr/bin:/usr/sbin
UseDNS no
CONFIG
cat >"$HOME/.ssh/config" <<'CONFIG'
Host keyless.invalid
  HostName forge.invalid
  Port 2222
  User fixture
  IdentitiesOnly yes
  IdentityFile none
  UserKnownHostsFile /tmp/config/pinned
  StrictHostKeyChecking yes
  ForwardAgent no
  LogLevel ERROR
Host forge.invalid
  Port 2222
  User fixture
  IdentityFile /tmp/config/client
  IdentitiesOnly yes
  UserKnownHostsFile /tmp/config/pinned
  StrictHostKeyChecking yes
  BatchMode yes
  ConnectTimeout 3
  ForwardAgent no
  LogLevel ERROR
CONFIG
/usr/sbin/sshd -D -e -f /tmp/config/peer </dev/null 2>/tmp/config/server.log &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" || true' EXIT
for attempt in $(seq 1 100); do
  if test -s /tmp/config/daemon.pid; then break; fi
  kill -0 "$server"
  sleep 0.02
done
test -s /tmp/config/daemon.pid
if ssh -n -o UserKnownHostsFile=/dev/null forge.invalid true 2>/dev/null; then exit 55; fi
ssh -n forge.invalid 'test "$(id -un)" = fixture && test -z "$SSH_AUTH_SOCK"'
touch /run/koda-ssh-fixture
echo "Isolated SSH peer active. Missing pin refused."
ssh -n forge.invalid 'set -e
git init -q --bare --object-format=sha256 --initial-branch=main /tmp/origin.git
git init -q --object-format=sha256 --initial-branch=main /tmp/peer/repo
cd /tmp/peer/repo
git config user.name Fixture
git config user.email fixture@example.invalid
git remote add origin ssh://fixture@forge.invalid/tmp/origin.git
git remote add no-key ssh://fixture@keyless.invalid/tmp/origin.git
printf "data" > "two words.txt"'
cd /app
cp -R /snapshot/* .
export KODA_SSH_FIXTURE=isolated
node node_modules/vitest/vitest.mjs run --project node --maxWorkers=1 --reporter=verbose src/core/api/compose/m6-ssh.test.ts
echo KODA_ISOLATED_TEST_PASS
KODA_CHILD
)
exec bwrap --unshare-user --unshare-pid --unshare-net --unshare-ipc --unshare-uts --die-with-parent \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/sbin /sbin \
  --ro-bind "$(command -v node)" /tools/node \
  --dev /dev --proc /proc --tmpfs /tmp --tmpfs /run --tmpfs /etc \
  --clearenv --setenv PATH /fixture/bin:/tools:/usr/bin:/usr/sbin --setenv TERM xterm \
  --setenv LANG C --setenv HOME /tmp/peer --setenv CI 1 --setenv VITEST_MAX_WORKERS 1 \
  "${payload[@]}" \
  --tmpfs /app --ro-bind "$PWD/node_modules" /app/node_modules \
  --tmpfs /app/node_modules/.vite --tmpfs /app/node_modules/.vite-temp \
  "${inputs[@]}" \
  --chdir /tmp /bin/bash -ec "$inner" </dev/null
