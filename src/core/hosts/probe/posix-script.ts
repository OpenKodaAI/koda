/**
 * What a POSIX host has (L24b §5.8). It only asks. The one thing that it makes, and takes away again,
 * is a private folder in the temporary one, for the output of programs and the test of a socket.
 * Each answer is a line `koda-probe <name> <value>`, so what a login file prints is passed over.
 */

import { NODE_FITS } from '../install/portable';
import { q } from '../install/shell';

export const PROBE_MARK = 'koda-probe';
export const AGENT_CLIS = [
  ...['claude', 'codex', 'copilot', 'agy', 'grok', 'vibe-acp', 'kimi', 'qwen', 'mcode', 'opencode'],
  'gemini',
] as const;
export const FORGE_CLIS = ['gh', 'glab'] as const;
export const TOOLS = ['tmux', 'rg', 'docker', 'inotifywait', 'fswatch'] as const;

/**
 * `$1` seconds for a program that may never answer. It writes to a file: a child that it leaves
 * behind would hold a pipe open for as long as it lives.
 */
export const LIMIT = `lim() {
  s=$1; shift
  "$@" </dev/null >"$o" 2>/dev/null &
  p=$!
  ( n=0; while [ $n -lt "$s" ] && kill -0 $p; do sleep 1; n=$((n+1)); done; pkill -9 -P $p; kill -9 $p ) >/dev/null 2>&1 &
  wait $p 2>/dev/null; r=$?
  cat "$o" 2>/dev/null
  return $r
}`;

export const POSIX_PROBE = `LC_ALL=C; export LC_ALL
umask 077
say() { printf '${PROBE_MARK} %s %s\\n' "$1" "$(printf '%s' "$2" | tr -d '\\r' | head -n 1)"; }
d=$(mktemp -d "\${TMPDIR:-/tmp}/koda-probe.XXXXXX" 2>/dev/null) && say temp "$d"
o=/dev/null
[ -n "$d" ] && o=$d/o
${LIMIT}
u=$(uname -s); m=$(uname -m)
say os "$u"
say arch "$m"
say user "$(id -un)"
say home "$(cd "$HOME" 2>/dev/null && pwd -P)"
sh=\${SHELL:-}
[ -n "$sh" ] || sh=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)
say shell "\${sh:-/bin/sh}"
login=$(lim 5 "\${sh:-/bin/sh}" -lc 'printf "\\nkoda-path=%s\\n" "$PATH"; printf koda-config=; printenv XDG_CONFIG_HOME; printf "\\nkoda-data="; printenv XDG_DATA_HOME')
of() { printf '%s\\n' "$login" | sed -n "s/^koda-$1=//p" | tail -n 1; }
lp=$(of path)
say config "$(of config)"
say data "$(of data)"
case $lp in *:* | /*) PATH=$lp; export PATH ;; esac
say path "$PATH"
where() { w=$(command -v "$1" 2>/dev/null); case $w in /*) printf '%s' "$w" ;; esac; }
ver() { lim 5 "$@" | sed -n 's/[^0-9]*\\([0-9][0-9A-Za-z.+-]*\\).*/\\1/p' | head -n 1; }
if [ -n "$(where git)" ]; then say git "$(ver git --version)"; fi
if [ -n "$(where node)" ]; then say node "$(ver node --version)"; fi
if [ -n "$(where uv)" ]; then say uv "$(ver uv --version)"; fi
for t in ${TOOLS.join(' ')}; do [ -n "$(where $t)" ] && say tool "$t"; done
for t in ${AGENT_CLIS.join(' ')}; do
  w=$(where $t); [ -n "$w" ] && say agent "$t $(ver "$w" --version) $w"
done
for t in ${FORGE_CLIS.join(' ')}; do [ -n "$(where $t)" ] && say forge "$t $(ver $t --version)"; done
case $u in
  Linux)
    g=$(getconf GNU_LIBC_VERSION 2>/dev/null) && say glibc "\${g#glibc }"
    say cpus "$(getconf _NPROCESSORS_ONLN 2>/dev/null || grep -c ^processor /proc/cpuinfo)"
    say memKiB "$(sed -n 's/^MemTotal: *\\([0-9]*\\) kB$/\\1/p' /proc/meminfo)"
    if [ -z "$(where bwrap)" ]; then say sandbox bwrap_missing
    elif lim 5 bwrap --unshare-all --die-with-parent --ro-bind / / --proc /proc --dev /dev true; then say sandbox bwrap
    else say sandbox userns_restricted; fi
    ;;
  Darwin)
    say osver "$(sw_vers -productVersion 2>/dev/null)"
    say cpus "$(sysctl -n hw.ncpu)"
    say memBytes "$(sysctl -n hw.memsize)"
    [ "$(stat -f %u /dev/console 2>/dev/null)" = "$(id -u)" ] && say display aqua
    if lim 5 sandbox-exec -p '(version 1)(allow default)' true; then say sandbox seatbelt
    else say sandbox seatbelt_failed; fi
    ;;
  *)
    say cpus "$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null)"
    say memBytes "$(sysctl -n hw.physmem 2>/dev/null)"
    say sandbox unsupported
    ;;
esac
case $u-$m in
  Linux-x86_64 | Linux-amd64 | Linux-aarch64 | Linux-arm64 | Darwin-*) ;;
  *)
    # No build of Koda is for this system. What it would need of the host (§5.29).
    n=$(where node)
    if [ -n "$n" ] && lim 5 "$n" --no-warnings -e ${q(NODE_FITS)} >/dev/null; then say portable node; fi
    if [ -n "$(where script)" ]; then say portable script; fi
    ;;
esac
who 2>/dev/null | while read -r n rest; do
  [ "$n" = "$(id -un)" ] && case $rest in ":"[0-9]* | *"(:"[0-9]*) say display x11 ;; esac
done
say done 1
`;

/** Takes the folder of the test away again. Only that one, and only when nothing else is in it. */
export const POSIX_PROBE_END = (quotedFolder: string) =>
  `rm -f -- ${quotedFolder}/s ${quotedFolder}/o && rmdir -- ${quotedFolder}\n`;
