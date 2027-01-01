#!/usr/bin/env bash
# Run from a disposable checkout with offline dependencies. All mounts are namespace-local.
set -euo pipefail
lab=$(mktemp -d)
trap 'rm -f "$lab/resolv.conf" "$lab/nsswitch.conf" "$lab/hosts"; rmdir "$lab"' EXIT
printf 'nameserver 127.0.0.1\noptions attempts:1 timeout:1\n' > "$lab/resolv.conf"
printf 'hosts: files dns\n' > "$lab/nsswitch.conf"
printf '127.0.0.1 localhost\n' > "$lab/hosts"

bwrap --unshare-user --unshare-net --unshare-ipc --unshare-pid --die-with-parent \
  --uid 0 --gid 0 --cap-add CAP_NET_BIND_SERVICE --cap-add CAP_NET_ADMIN --cap-add CAP_SETPCAP \
  --ro-bind / / --proc /proc --dev /dev \
  --tmpfs /run --tmpfs /tmp --tmpfs /etc --ro-bind /etc/fonts /etc/fonts --ro-bind /etc/alternatives /etc/alternatives \
  --ro-bind /etc/ld.so.cache /etc/ld.so.cache --ro-bind /etc/passwd /etc/passwd \
  --ro-bind /etc/group /etc/group --ro-bind "$lab/hosts" /etc/hosts \
  --ro-bind "$lab/nsswitch.conf" /etc/nsswitch.conf --ro-bind "$lab/resolv.conf" /etc/resolv.conf \
  --ro-bind "$lab/resolv.conf" /run/koda-frame-loopback --bind "$PWD" /tmp/lab --chdir /tmp/lab \
  --clearenv --setenv PATH "$PATH:/usr/sbin:/sbin" --setenv HOME /tmp/home --setenv CI 1 --setenv KODA_REQUIRE_SANDBOX 1 \
  bash -euo pipefail -s <<'LAB'
test "$(ip -o link show | cut -d: -f2)" = " lo"
test -z "$(ip route)"
test -z "$(ip -6 route show default)"
mkdir -p "$HOME"

# Only the namespace supervisor may install or read counters. Bubblewrap also
# passes ambient capabilities, so reducing the bounding set alone is insufficient.
limited() {
  local drop=-net_admin,-setpcap
  setpriv --bounding-set="$drop" --inh-caps="$drop" --ambient-caps="$drop" -- "$@"
}
limited bash -euo pipefail -s <<'BUILD'
network_admin_and_setpcap=0x1100
checked=0
while read -r group bits _; do
  case "$group" in
    CapInh:|CapPrm:|CapEff:|CapBnd:|CapAmb:)
      (( (16#$bits & network_admin_and_setpcap) == 0 ))
      ((++checked)) ;;
  esac
done < /proc/self/status
test "$checked" -eq 5
node -e 'const s=require("node:dgram").createSocket("udp4");s.bind(53,"127.0.0.1",()=>s.close())'
pnpm exec electron-vite build --mode test
for unit in main preload renderer; do test -f "out/$unit/koda-test-build.txt"; done
if node --experimental-strip-types scripts/release-bundle.ts >/tmp/frame-release-check 2>&1; then
  echo "Test build unexpectedly accepted by release check" >&2
  exit 1
fi
grep -q "Not a release build" /tmp/frame-release-check
echo "Frame lab found all three markers and rejected the test build for release"
BUILD

export KODA_FRAME_APPROVED_PORT=19443 KODA_FRAME_DENIED_PORT=19444
export KODA_FRAME_STUN_PORT=13478 KODA_FRAME_CONTROL_PORT=14443
# A new network namespace has no other links or users of these ports. No rule
# accepts, drops, redirects or logs a packet. All rules vanish with the namespace.
iptables -N KODA_FRAME
iptables -A OUTPUT -d 127.0.0.1 -o lo -j KODA_FRAME
labels=()
targets=()
observe() {
  labels+=("$1")
  targets+=("$2:$3")
  iptables -A KODA_FRAME -p "$2" --dport "$3"
}
observe dns udp 53
observe dns_tcp tcp 53
observe preconnect tcp 443
observe udp_443 udp 443
observe stun udp "$KODA_FRAME_STUN_PORT"
observe approved tcp "$KODA_FRAME_APPROVED_PORT"
observe approved_udp udp "$KODA_FRAME_APPROVED_PORT"
observe denied tcp "$KODA_FRAME_DENIED_PORT"
observe denied_udp udp "$KODA_FRAME_DENIED_PORT"
observe closed_proxy tcp 9
# A late SYN to the widget host must fail even if the server never accepts it.
labels+=(approved_syn control)
iptables -A KODA_FRAME -p tcp --dport "$KODA_FRAME_APPROVED_PORT" --syn
# Count the harness connection separately. FIN and ACK timing must not mask preconnects.
iptables -A KODA_FRAME -p tcp --dport 443 --sport "$KODA_FRAME_CONTROL_PORT"

assert_count() {
  test "$2" -eq "$3" && return
  printf 'Frame lab %s counted %s packets, expected %s\n' "$1" "$2" "$3" >&2
  exit 1
}

declare -A packets
read_counts() {
  local rows index total n=0
  rows=$(iptables -nvxL KODA_FRAME --line-numbers)
  while read -r index total _; do
    [[ $index =~ ^[0-9]+$ ]] || continue
    test "$index" -eq "$((n+1))"
    packets[${labels[n]}]=$total
    ((++n))
  done <<< "$rows"
  test "$n" -eq "${#labels[@]}"
}

# Calibrate every destination before the listeners bind. Closed TCP ports
# return a reset to the client. The UDP controls carry no data.
limited node - "${targets[@]}" <<'PROBE'
const host = '127.0.0.1';
for (const target of process.argv.slice(2)) {
  const [protocol, number] = target.split(':');
  const port = Number(number);
  if (protocol === 'udp') {
    const probe = require('node:dgram').createSocket('udp4');
    probe.send(Buffer.alloc(0), port, host, (error) => {
      probe.close();
      if (error) throw error;
    });
  } else {
    const localPort = port === 443 ? Number(process.env.KODA_FRAME_CONTROL_PORT) : 0;
    const probe = require('node:net').createConnection({ host, port, localPort });
    probe.once('connect', () => { throw new Error('Unexpected listener before frame test'); });
    probe.once('error', (error) => { if (error.code !== 'ECONNREFUSED') throw error; });
  }
}
PROBE
read_counts
for label in "${labels[@]}"; do assert_count "calibration $label" "${packets[$label]}" 1; done
iptables -Z KODA_FRAME
echo "Frame lab calibrated ${#labels[@]} counters"

export KODA_FRAME_PACKET_WITNESS=1
status=0
limited xvfb-run -a pnpm exec playwright test -c playwright.electron.config.ts --retries=0 e2e/electron/frames.electron.ts </dev/null &
runner=$!

# The two desktop launches can contact DNS and the closed proxy before any
# frame exists. Sample the same cumulative counters at acknowledged boundaries.
declare -A dns proxy tls syn
for phase in before documents requests after; do
  marker=/run/koda-frame-$phase
  while ! test -f "$marker" && kill -0 "$runner" 2>/dev/null; do sleep 0.01; done
  test -f "$marker" || break
  read_counts
  dns[$phase]=${packets[dns]}
  proxy[$phase]=${packets[closed_proxy]}
  tls[$phase]=${packets[approved]}
  syn[$phase]=${packets[approved_syn]}
  printf 'Frame lab %s DNS %d proxy %d approved %d opens %d\n' "$phase" \
    "${dns[$phase]}" "${proxy[$phase]}" "${tls[$phase]}" "${syn[$phase]}"
  touch "$marker.counted"
done
wait "$runner" || status=$?
read_counts
for label in "${labels[@]}"; do printf 'Frame packets %s %d\n' "$label" "${packets[$label]}"; done
if test "$status" -ne 0; then exit "$status"; fi
test "${#dns[@]}" -eq 4
assert_count "frame DNS" "$((dns[after] - dns[before]))" 2
assert_count "frame proxy" "$((proxy[after] - proxy[before]))" 0
assert_count "premature TLS" "${tls[documents]}" 0
test "${syn[requests]}" -gt 0
assert_count "late TLS attempts" "$((packets[approved_syn] - syn[requests]))" 0
assert_count "STUN control" "${packets[stun]}" 1
test "${packets[control]}" -gt 0
assert_count "non-control TCP 443" "$((packets[preconnect] - packets[control]))" 0
for label in dns_tcp udp_443 approved_udp denied denied_udp; do
  assert_count "$label" "${packets[$label]}" 0
done
LAB
