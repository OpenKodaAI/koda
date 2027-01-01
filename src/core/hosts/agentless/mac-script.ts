import type { SandboxScript } from './launch-script';

/**
 * The sandbox of a Mac (L24b §5.7, L09 §5.10). Seatbelt decides each access by its path when it
 * happens, and the last rule that fits is the one that counts. Nothing is allowed at first.
 */

/**
 * What every program of a Mac needs, and nothing of it is a file or a network. These are the names
 * that the sandbox of this computer allows too (`@anthropic-ai/sandbox-runtime`).
 */
const names = (kind: string, list: string) =>
  list
    .trim()
    .split(/\s+/)
    .map((name) => `(${kind} "${name}")`)
    .join(' ');

const SERVICES = `com.apple.audio.systemsoundserver com.apple.distributed_notifications@Uv3
com.apple.FontObjectsServer com.apple.fonts com.apple.logd com.apple.lsd.mapdb
com.apple.PowerManagement.control com.apple.system.logger com.apple.system.notification_center
com.apple.system.opendirectoryd.libinfo com.apple.system.opendirectoryd.membership
com.apple.bsd.dirhelper com.apple.securityd.xpc com.apple.coreservices.launchservicesd
com.apple.SecurityServer`;
const SYSTEM_FACTS = `hw.activecpu hw.busfrequency_compat hw.byteorder hw.cacheconfig
hw.cachelinesize_compat hw.cpufamily hw.cpufrequency hw.cpufrequency_compat hw.cputype
hw.l1dcachesize_compat hw.l1icachesize_compat hw.l2cachesize_compat hw.l3cachesize_compat
hw.logicalcpu hw.logicalcpu_max hw.machine hw.memsize hw.ncpu hw.nperflevels hw.packages
hw.pagesize_compat hw.pagesize hw.physicalcpu hw.physicalcpu_max hw.tbfrequency_compat
hw.vectorunit kern.argmax kern.bootargs kern.hostname kern.maxfiles kern.maxfilesperproc
kern.maxproc kern.ngroups kern.osproductversion kern.osrelease kern.ostype kern.osvariant_status
kern.osversion kern.secure_kernel kern.tcsm_available kern.tcsm_enable kern.usrstack64
kern.version kern.willshutdown machdep.cpu.brand_string machdep.ptrauth_enabled
security.mac.lockdown_mode_state sysctl.proc_cputype vm.loadavg`;
const FACT_GROUPS = `hw.optional.arm hw.optional.armv8_ hw.perflevel kern.proc.all kern.proc.pgrp.
kern.proc.pid. machdep.cpu. net.routetable.`;

const BASE = `(version 1)
(deny default)
(allow process-exec process-fork)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow mach-priv-task-port (target same-sandbox))
(allow user-preference-read distributed-notification-post ipc-posix-shm ipc-posix-sem)
(allow iokit-get-properties)
(allow iokit-open ${names('iokit-registry-entry-class', 'IOSurfaceRootUserClient RootDomainUserClient')} (iokit-user-client-class "IOSurfaceSendRight"))
(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))
(allow mach-lookup ${names('global-name', SERVICES)})
(allow sysctl-read ${names('sysctl-name', SYSTEM_FACTS)} ${names('sysctl-name-prefix', FACT_GROUPS)})
(allow sysctl-write (sysctl-name "kern.tcsm_enable"))
(allow file-ioctl ${names('literal', '/dev/null /dev/zero /dev/random /dev/urandom /dev/dtracehelper /dev/tty')})
(allow file-read* (literal "/") (subpath "/dev"))
(allow file-write-data ${names('literal', '/dev/null /dev/zero /dev/tty /dev/dtracehelper')} (subpath "/dev/fd"))
(allow file-read-metadata (vnode-type DIRECTORY))`;

const TERMINAL = `(allow pseudo-tty)
(allow file-ioctl file-read* file-write* (literal "/dev/ptmx") (regex #"^/dev/ttys"))`;

const FENCE = `
# Each path with the one it leads to: the system compares with that one, and /etc is a link here.
both() {
  while IFS= read -r k_p; do
    printf '%s\\n' "$k_p"
    k_t=$(real "$k_p")
    [ -z "$k_t" ] || printf '%s\\n' "$k_t"
  done | LC_ALL=C sort -u
}
# One rule for the paths on its input, and none without a path.
rule() {
  LC_ALL=C sed 's/[\\\\"]/\\\\&/g; s/.*/  ('"$2"' "&")/' > "$k_box/rule"
  [ -s "$k_box/rule" ] || return 0
  printf '(%s\\n' "$1"
  cat "$k_box/rule"
  printf ')\\n'
}
above() {
  while IFS= read -r k_p; do
    while [ -n "$k_p" ]; do
      printf '%s\\n' "$k_p"
      k_p=\${k_p%/*}
    done
  done | LC_ALL=C sort -u
}
# The system closes a path by its name, whether it is there or not.
stand() { k_put=; }
fence() {
  {
    cat << 'K_BASE'
${BASE}
K_BASE
    [ -z "$k_pty" ] || cat << 'K_TERMINAL'
${TERMINAL}
K_TERMINAL
    case $k_way in
      # Everybody on the host reaches this port. Its proxy answers only who has the word of the command.
      door) printf '(allow network-outbound (remote ip "localhost:%s"))\\n' "$k_door" ;;
      host) printf '(allow network*)\\n(allow system-socket)\\n' ;;
    esac
    sorted r | both | rule 'allow file-read*' subpath
    sorted w | both | rule 'allow file-read* file-write*' subpath
    cat "$k_box/held" "$k_box/absent" | rule 'deny file-write*' subpath
    # A folder that moves takes what is held in it to a name that no rule knows.
    {
      sorted w
      cat "$k_box/pinned"
      sed -n 's/^L //p' "$k_box/links" "$k_box/ways"
      sorted d | both | pins
    } | LC_ALL=C sort -u | rule 'deny file-write-unlink' literal
    # A denied path goes last, so nothing opens it again.
    { sorted d | both; cat "$k_box/shut"; } | rule 'deny file-read* file-write*' subpath
    sorted k | both | rule 'allow file-read*' subpath
    sorted k | both | above | rule 'allow file-read-metadata' literal
  } > "$k_box/profile"
}
boxed() {
  ( cd -- "$k_cwd" && PATH=$k_want exec "$k_tool" -f "$k_box/profile" "$@" )
}
`;

export const SEATBELT: SandboxScript = {
  tool: '/usr/bin/sandbox-exec',
  functions: FENCE,
  bare: `"$k_tool" -p '(version 1)(allow default)'`,
  // The system tells only its administrators what it refused.
  missed: '',
};
