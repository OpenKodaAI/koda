import { STARTED } from '../install/shell';
import { NAP } from '../posix/job-scripts';
import { DENIED_SCRIPT } from './denied-script';
import { GIT_SCRIPT } from './git-script';
import { NOTES } from './note-script';
import { WAYS_SCRIPT } from './ways-script';

/**
 * Runs one command of an agent on a host in the sandbox of its system (L24b §5.7, L09 §5.10). What
 * is on the host decides the details, so this is a script of the host and not of this computer.
 */

/** What there is to protect, before a system says how. */
const SURVEY = `
sorted() { LC_ALL=C sort -u "$k_box/$1"; }
real() (
  if [ -d "$1" ]; then cd -P -- "$1" && pwd -P; else readlink -f -- "$1"; fi
) 2> /dev/null
# Every folder from a writable one down to this path. One that could be renamed would take what is
# protected in it along, and leave its name free.
pins() {
  while IFS= read -r k_p; do
    while below "$k_p"; do
      printf '%s\\n' "$k_p"
      k_p=\${k_p%/*}
    done
  done | LC_ALL=C sort -u
}
survey() {
  : > "$k_box/absent" && : > "$k_box/closed" && : > "$k_box/many"
  listed > "$k_box/found"
  ! grep -qx odd "$k_box/found" || return 1
  sed -n 's/^D //p' "$k_box/found" | LC_ALL=C sort -u > "$k_box/gits"
  # Something must be there to be held. Git makes both folders itself.
  while IFS= read -r k_p; do
    [ -f "$k_p/HEAD" ] && [ ! -e "$k_p/commondir" ] || continue
    for k_n in hooks info; do
      [ -e "$k_p/$k_n" ] || [ -h "$k_p/$k_n" ] || mkdir "$k_p/$k_n" 2> /dev/null || continue
      printf 'P %s\\n' "$k_p/$k_n"
    done
  done < "$k_box/gits" >> "$k_box/found"
  sed -n 's/^P //p' "$k_box/found" | LC_ALL=C sort -u > "$k_box/before"
  sed -n '/^[LT] /p' "$k_box/found" > "$k_box/links"
  while IFS= read -r k_p; do
    for k_n in config config.worktree hooks info commondir gitdir; do
      [ -e "$k_p/$k_n" ] || [ -h "$k_p/$k_n" ] || printf '%s\\n' "$k_p/$k_n"
    done
  done < "$k_box/gits" >> "$k_box/absent"
  # An entry is closed where it leads, and where it led before a command that is still there.
  ways && stand || return 1
  [ -z "$k_put" ] || ways || return 1
  # Others read this file, so it is there as a whole or not at all.
  sed -n '/^[LT] /p' "$k_box/way" > "$k_box/ways.new" && mv "$k_box/ways.new" "$k_box/ways" || return 1
  sed -n 's/^E //p' "$k_box/way" >> "$k_box/d"
  # Another name of a protected file is a way around it.
  others before > "$k_box/aliases" && others d > "$k_box/shut" || return 1
  # What is held as it is: the entries, their other names, and where their links lead.
  {
    cat "$k_box/before" "$k_box/aliases"
    sed -n 's/^L //p' "$k_box/links" | while IFS= read -r k_p; do
      k_t=$(real "$k_p")
      [ -z "$k_t" ] || ! below "$k_t" || printf '%s\\n' "$k_t"
    done
  } | LC_ALL=C sort -u > "$k_box/held"
  {
    cat "$k_box/gits"
    sed -n 's/^F //p' "$k_box/way"
    cat "$k_box/before" "$k_box/aliases" "$k_box/shut" | sed 's,/[^/]*$,,'
  } | pins > "$k_box/pinned"
}
`;

/** What one system adds. */
export interface SandboxScript {
  /** The full path of its program, or its name. */
  tool: string;
  /**
   * `stand` puts something where a denied path is not there yet, `fence` writes what the program is
   * told, and `boxed` runs a command in it.
   */
  functions: string;
  /** Runs one command in a sandbox that keeps nothing away. */
  bare: string;
  /** Says that the command missed the network, where the system counts that. */
  missed: string;
}

/**
 * Its arguments are its folder, the folder of the command, the way to the network, the program and
 * the folder of the door or nothing, a word when the command has a terminal, the paths each after
 * the name of its list, and after `--` the command. 125 with a file `refused` says that no sandbox
 * could be made, and one called `failed` that this host makes none at all. The command did not start
 * then. A file `net` says that it missed the network, where the system counts that.
 */
export const launchScript = ({ tool, functions, bare, missed }: SandboxScript) => `k_box=$1
k_cwd=$2
k_way=$3
k_bridge=$4
k_door=$5
k_pty=$6
shift 6
k_mask=$(umask)
k_want=$PATH
PATH=/usr/bin:/bin:/usr/sbin:/sbin:$PATH
umask 077
k_stop=
trap 'k_stop=1' HUP INT TERM
refuse() {
  unstand
  : > "$k_box/refused"
  rm -f "$k_box/before" "$k_box/ways"
  exit 125
}
${NAP}${STARTED}${GIT_SCRIPT}${NOTES}${DENIED_SCRIPT}${WAYS_SCRIPT}${SURVEY}${functions}
[ -d "$k_box" ] || mkdir "$k_box" || exit 125
for k_n in r w d k q; do : > "$k_box/$k_n" || refuse; done
while [ "$1" != -- ]; do
  printf '%s\\n' "$2" >> "$k_box/$1" || refuse
  shift 2
done
shift
printf '%s %s\\n' "$$" "$(started "$$")" > "$k_box/pid"
folders > "$k_box/was" || refuse
k_tool=$(command -v ${tool}) || { : > "$k_box/failed"; refuse; }
survey && fence || refuse
# The same sandbox, with nothing in it. When this ends well, a code is one of the command.
boxed /bin/sh -c : < /dev/null > /dev/null 2> "$k_box/why" || {
  # What this command may use can be the reason. A sandbox around everything has none of it.
  ${bare} /bin/sh -c : < /dev/null > /dev/null 2>&1 || : > "$k_box/failed"
  refuse
}
( trap - HUP INT TERM; while nap 1 && [ -d "$k_box" ]; do glance; done ) < /dev/null > /dev/null 2>&1 &
k_watch=$!
k_code=143
[ -n "$k_stop" ] || {
  umask "$k_mask"
  boxed "$@"
  k_code=$?
  umask 077
}
# A \`TERM\` that comes before the watcher has put the trap away is lost (R5249).
# Bash says that it was killed, to the errors of the command, unless somebody waits for it (R5355).
{ kill -KILL "$k_watch"; wait "$k_watch"; } 2> /dev/null
finish
${missed}exit "$k_code"
`;
