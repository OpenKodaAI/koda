import { q, STARTED } from './shell';

/** Start, stop and bookkeeping of one namespace on a POSIX host (L24b §2.6, §5.13). */

/** \`<pid> <start time>\` in \`run/core.pid\`, written by the Core of the host when it listens. */
const RUNNING = `
running() {
  [ -f "$ns/run/core.pid" ] && [ ! -h "$ns/run/core.pid" ] || return 1
  read -r pid began rest < "$ns/run/core.pid" || return 1
  case $pid$began in '' | *[!0-9]*) return 1 ;; esac
  [ "$pid" -gt 1 ] && [ -n "$began" ] || return 1
  [ "$(started "$pid")" = "$began" ]
}
${STARTED}`;

const space = (namespace: string) => `
root
ns=n/${namespace}
folder n
folder "$ns"
folder "$ns/run"
folder "$ns/data"
`;

/**
 * \`--detach\` returns when the Core listens, so the exit code is the result. A Core that is older than
 * its database says so with 4 and changes nothing (L02 §5.4). Without \`sha256\` the version is one that
 * another version of the desktop put there: its mark has to be there, and nobody knows its hash. 69
 * comes from the bundle that runs on the Node of the host: that one is gone, or is another now (§5.29).
 * The search path is the one of the user's login shell, which SSH does not run for this script. The
 * programs of this script come from the system.
 */
export const start = (
  namespace: string,
  version: string,
  sha256: string | undefined,
  { loopback, path }: { loopback: boolean; path: string | null },
) => `
${space(namespace)}
complete ${q(`core/${version}`)} ${q(sha256 ?? '')} || die incomplete
here=$(pwd -P)
ulimit -c 0
${path === null ? '' : `PATH=${q(path)}; export PATH\n`}"core/${version}/bin/koda-core" serve --data-dir "$here/$ns/data" \\
  --socket "$here/$ns/run/core.sock" ${loopback ? '--loopback ' : ''}--detach < /dev/null > /dev/null 2>&1
case $? in 0) say ok ;; 4) die newer ;; 69) die node ;; *) die failed ;; esac
`;

/** The folder for the key, made before the first start. */
export const keyFolder = (namespace: string) => `
${space(namespace)}
say "ok $(pwd -P)/$ns/data"
`;

/** The key takes its name in one step, so a Core never reads half of it (L24b §5.13). */
export const key = (namespace: string, temporary: string) => `
${space(namespace)}
e=$(chmod 600 "$ns/data/"${q(temporary)} 2>&1) || why "$e" failed
e=$(mv -f "$ns/data/"${q(temporary)} "$ns/data/link.key" 2>&1) || why "$e" failed
say ok
`;

/**
 * Whether Koda put a Core of this desktop here (L24b §5.23.1). It makes and changes nothing. A home
 * folder that cannot be read now is no answer: it is not taken for an empty one.
 */
export const isThere = (namespace: string) => `
case $HOME in /*) ;; *) die home ;; esac
[ -d "$HOME" ] && [ -x "$HOME" ] || die home
[ ! -d "$HOME/.koda" ] || [ -x "$HOME/.koda" ] || die denied
[ ! -d "$HOME/.koda/n" ] || [ -x "$HOME/.koda/n" ] || die denied
ns=$HOME/.koda/n/${namespace}
[ ! -d "$ns" ] || [ -x "$ns" ] || die denied
if [ -f "$ns/core-version" ] || [ -f "$ns/data/link.key" ]; then say 'ok there'; else say 'ok absent'; fi
`;

/** The versions of \`core-version\`: the one that runs, and the one before it. */
export const recorded = (namespace: string) => `
root
file=n/${namespace}/core-version
[ -f "$file" ] && [ ! -h "$file" ] || { say ok; exit 0; }
now= before=
read -r now before rest < "$file"
say "ok $now $before"
`;

/** `<port> <pid> <start time>`. A port whose process is gone may be anybody's by now. */
export const port = (namespace: string) => `
root
ns=n/${namespace}
${STARTED}
file=$ns/run/core.port
[ -f "$file" ] && [ ! -h "$file" ] || { say ok; exit 0; }
read -r port pid began rest < "$file" || { say ok; exit 0; }
case $port$pid$began in '' | *[!0-9]*) say ok; exit 0 ;; esac
[ "$pid" -gt 1 ] && [ -n "$began" ] && [ "$(started "$pid")" = "$began" ] || { say ok; exit 0; }
say "ok $port"
`;

export const stop = (namespace: string) => `
root
ns=n/${namespace}
${RUNNING}
running || { say 'ok absent'; exit 0; }
kill -TERM "-$pid" 2> /dev/null || kill -TERM "$pid" 2> /dev/null
left=20
while running && [ "$left" -gt 0 ]; do sleep 1; left=$((left - 1)); done
running && { kill -KILL "-$pid" 2> /dev/null || kill -KILL "$pid" 2> /dev/null; sleep 1; }
running && die failed
say 'ok stopped'
`;

export const record = (namespace: string, version: string, temporary: string) => `
${space(namespace)}
old=
[ -f "$ns/core-version" ] && [ ! -h "$ns/core-version" ] && read -r now before rest < "$ns/core-version" \\
  && { if [ "$now" = ${q(version)} ]; then old=\${before-}; else old=$now; fi; }
e=$( (printf '%s\\n' "${version}\${old:+ $old}" > "$ns/"${q(temporary)}) 2>&1) || why "$e" failed
e=$(mv "$ns/"${q(temporary)} "$ns/core-version" 2>&1) || why "$e" failed
say ok
`;

/**
 * A version goes when its name is one of a version, its mark is a day old and no namespace names it.
 * One without a mark was never complete under its own name, so it goes too.
 */
export const prune = `
root
folder core
folder n
gone=
for dir in core/*; do
  name=\${dir#core/}
  case $name in *.tmp-* | *.old-* | *[!0-9A-Za-z.-]*) continue ;; [0-9]*.[0-9]*.[0-9]*) ;; *) continue ;; esac
  [ ! -h "$dir" ] && [ -d "$dir" ] || continue
  [ ! -e "$dir/.complete" ] || [ -n "$(find "$dir/.complete" -prune -mtime +0)" ] || continue
  used=
  for file in n/*/core-version; do
    [ -f "$file" ] && [ ! -h "$file" ] || continue
    now= before=
    read -r now before rest < "$file"
    if [ "$now" = "$name" ] || [ "$before" = "$name" ]; then used=1; fi
  done
  [ -z "$used" ] || continue
  rm -rf "$dir" && gone="$gone $name"
done
say "ok$gone"
`;

/**
 * The folder of a namespace is its claim on what desktops share. It is made by the first step of an
 * install, so what is shared goes only when nobody else has one. `rm` never follows a link.
 */
export const remove = (namespace: string) => `
root
folder n
ns=n/${namespace}
[ ! -h "$ns" ] || die link
${RUNNING}
running && die running
# The one that holds the permissions of a person at a Mac (L23 §5.11).
[ ! -f "$ns/run/desk.plist" ] || launchctl bootout "gui/$(id -u)/dev.koda.desk.${namespace}" 2> /dev/null
rm -rf "$ns" 2> /dev/null
[ ! -e "$ns" ] || die denied
for other in n/*/; do
  [ ! -d "$other" ] || { say 'ok shared'; exit 0; }
done
rm -rf core bin runtime desk n 2> /dev/null
[ -h "$HOME/.koda" ] || rmdir "$HOME/.koda" 2> /dev/null
say 'ok last'
`;
