import { GIT_SCRIPT } from '../agentless/git-script';
import { DOORS, PROGRAMS } from '../agentless/names';
import { prelude, q, STARTED } from '../install/shell';
import { LIMIT } from '../probe';
import { LOOK, UNBOX } from './job-scripts';

/**
 * The first script of a connection that does work on a POSIX host: the folders of this desktop
 * (L24b §2.6), what is too old in them, and what every later command needs to know.
 */

const DAY = 86_400_000;

export const RUN_DAYS = 7;
/** What one answer holds. The rest comes with the next connection. */
const MAX_JOBS = 500;

export const openHost = (options: {
  mark: string;
  namespace: string;
  /** Commands that Koda still has an open row for. Their files stay, however old they are. */
  open: readonly string[];
  now: number;
  /** 0 keeps nothing (\`tools.trashRetentionDays\`). */
  trashDays: number;
}) => {
  const { mark, namespace, open, now, trashDays } = options;
  return `{
${prelude(mark)}${STARTED}${LOOK}${LIMIT}
root
at=$(pwd -P)
folder n
ns=n/${namespace}
folder "$ns"
folder "$ns/run"
folder "$ns/trash"
folder "$ns/${DOORS}"
open=${q(` ${open.join(' ')} `)}
# No program lives longer than ten seconds without its connection, so these folders are left over.
# So are those of agent CLIs, with the key of a bridge in them.
for entry in "$ns"/${PROGRAMS}/*; do
  [ ! -d "$entry" ] || [ -h "$entry" ] || { rm -rf "$entry"; rm -rf "$ns/${DOORS}/\${entry#"\${entry%??????????}"}"; }
done
for entry in "$ns"/run/prc_*.d; do [ ! -d "$entry" ] || [ -h "$entry" ] || rm -rf "$entry"; done
find "$ns/run" -type f -name 'prc_*' -mtime +${RUN_DAYS - 1} 2> /dev/null | while read -r file; do
  id=\${file##*/}
  case $open in *" \${id%%.*} "*) ;; *) rm -f "$file" ;; esac
done
for entry in "$ns"/trash/*/*; do
  [ -d "$entry" ] && [ ! -h "$entry" ] || continue
  age=\${entry##*/}
  age=\${age%%-*}
  case $age in '' | *[!0-9]*) continue ;; esac
  [ "$age" -lt ${now - trashDays * DAY} ] && rm -rf "$entry"
done
rmdir "$ns"/trash/* 2> /dev/null
# The folders for the temporary files of runs. The slash follows the link that /tmp is on macOS.
find /tmp/ -maxdepth 1 -type d -name 'koda-run_*' -user "$(id -u)" -mtime +${RUN_DAYS - 1} \\
  -exec rm -rf {} + 2> /dev/null
say "at $at"
say "home $(cd "$HOME" && pwd -P)"
say "os $(uname -s)"
say "arch $(uname -m)"
say "libc $(getconf GNU_LIBC_VERSION 2> /dev/null)"
shell=\${SHELL:-/bin/sh}
o="$ns/run/path.$$"
path=$(lim 5 "$shell" -lc 'printf "\\nkoda-path=%s\\n" "$PATH"' | sed -n 's/^koda-path=//p' | tail -n 1)
rm -f "$o"
say "path $path"
k_mark=${q(mark)}
k_run=$at/$ns/run
${GIT_SCRIPT}${UNBOX}# What was around a command that Koda knows the end of. Its own shell may still be at work.
for box in "$k_run"/prc_*.box; do
  [ -d "$box" ] && [ ! -h "$box" ] || continue
  id=\${box##*/}
  id=\${id%.box}
  case $open in *" $id "*) continue ;; esac
  pid= began=
  [ ! -f "$box/pid" ] || read -r pid began < "$box/pid"
  [ -n "$began" ] && [ "$(started "$pid")" = "$began" ] || unbox "$id"
done
for file in "$k_run"/prc_*.pid; do
  [ -f "$file" ] || continue
  id=\${file##*/}
  look "\${id%.pid}"
done | head -n ${MAX_JOBS}
say done
exit 0
}
`;
};
