import { q, STARTED } from '../install/shell';
import type { HostCommand, HostPrivateFile } from '../ports';
import { folder, GROUPED, keepInput, NAP, whole, type PosixPlace } from './job-scripts';
import { TAKE_TERMINAL } from '../script';
import { ALL_RULES, NO_RULES } from '../terminal-rules';
import { preamble, words } from './preamble';

/**
 * Programs that live as long as their connection (L24b §5.6, the streaming mode). They run under a
 * supervisor: a connection that ends tells a process without a terminal nothing.
 */

/**
 * Writes the private files of a program. Only a `printf` of the shell itself keeps their text out of
 * the process list, and a name that is taken is not written.
 */
const written = (folder: string, files: readonly HostPrivateFile[]) =>
  `[ "$(command -v printf)" = printf ] && [ -d ${q(folder)} ] && [ ! -h ${q(folder)} ] || fail run
${files
  .map(
    ({ name, body }) =>
      `( set -C; printf %s ${q(body)} > ${q(`${folder}/${name}`)} ) 2> /dev/null || fail run\n`,
  )
  .join('')}`;

/** Runs a supervisor with the streams of the channel as its own. */
export const startPipes = (
  command: HostCommand,
  place: PosixPlace,
  options: {
    mark: string;
    /** A private folder of this one call, made before and removed after it. */
    folder: string;
    /** The supervisor and its own arguments. The command follows them. */
    under: readonly string[];
    /** Where the private files go, and what else ends with the program. */
    files?: { folder: string; gone: readonly string[] };
  },
) =>
  whole(`${preamble(command, place, options.mark)}${folder(place.run)}${
    options.files ? written(options.files.folder, command.files ?? []) : ''
  }k_own=${q(options.folder)}
mkdir -- "$k_own" 2> /dev/null || fail run
${GROUPED}${keepInput(3)}
umask "$k_mask"
PATH=$k_want
# The supervisor has a search path of its own.
case $k_program in /*) ;; */*) k_program=$PWD/$k_program ;; *) k_program=${q(command.argv[0] ?? '')} ;; esac
printf '%s\\n' "$k_mark"
printf '%s\\n' "$k_mark" >&2
grouped ${words(options.under)} "$k_program" ${words(command.argv.slice(1))}
exec 3<&-
wait "$!"
k_code=$?
/bin/rm -rf -- "$k_own" ${words(options.files?.gone ?? [])}
exit "$k_code"`);

/**
 * The supervisor of a terminal where the helper cannot run. The program owns the terminal, so the
 * desktop touches a file instead of sending frames. A clock of another computer has set its time:
 * only a change counts.
 *
 * An interactive shell gives each of its jobs a group, so the end goes to the whole session and not
 * to one group. A terminal that is gone belongs to nobody any more, so Linux asks for the session
 * itself. Elsewhere `ps` only knows the terminal, and then its groups are remembered from the last
 * second in which it was there (R5243).
 */
export const TERMINAL_SUPERVISOR = `k_stamp=$1
k_identity=$2
shift 2
${NAP}${STARTED}
k_terminal=$(tty) || exit 125
( umask 077; printf '%s %s\\n' "$$" "$(started "$$")" > "$k_identity" ) || exit 125
session() { awk '{ p = $1; sub(/^.*[)] /, ""); if (all || $4 == sid) print (all ? $4 : p) }' "$@" 2> /dev/null; }
# Its processes, or their groups. A terminal that is gone leaves its name to the next one, and then
# who asks is not on it.
k_me=$$
there() {
  ps -t "\${k_terminal#/dev/}" -o pid=,pgid= 2> /dev/null |
    awk -v "me=$k_me" -v "f=$1" '$1 == me { here = 1 } !($f in seen) { seen[$f]; list = list " " $f } END { if (here) print list }'
}
k_sid=
[ ! -r "/proc/$$/stat" ] || k_sid=$(session all=1 "/proc/$$/stat")
members() {
  if [ -n "$k_sid" ]; then cat /proc/[0-9]*/stat 2> /dev/null | session "sid=$k_sid"
  else
    k_now=$(there 1)
    if [ -n "$k_now" ]; then echo "$k_now"
    else ps -A -o pid=,pgid= | awk -v "list=$k_groups" 'BEGIN { n = split(list, a); while (n) in_list[a[n--]] } $2 in in_list { print $1 }'; fi
  fi
}
k_groups=$(ps -o pgid= -p "$$" 2> /dev/null)
remember() {
  [ -z "$k_sid" ] || return 0
  k_now=$(there 2)
  [ -z "$k_now" ] || k_groups=$k_now
}
# Everything of this session but this shell, the login that started it, and $2.
all() {
  k_found=
  for k_p in $(members); do
    [ "$k_p" = "$$" ] || [ "$k_p" = "$PPID" ] || [ "$k_p" = "$2" ] || {
      kill "-$1" "$k_p" 2> /dev/null && k_found=1
    }
  done
}
finish() {
  all HUP "$1"
  all CONT "$1"
  k_n=0
  # What reads the list is on it too. It is gone when it is asked to end.
  while all TERM "$1"; [ -n "$k_found" ] && [ "$k_n" -lt 20 ]; do nap 0.1; k_n=$((k_n + 1)); done
  all KILL "$1"
}
(
  trap ':' HUP INT QUIT TERM TSTP
  # Without \`exec\` the shell of macOS puts one more between, and this one would end itself. So it
  # would without an answer: the terminal can go right now, and its hangup must not stop the question.
  k_me=$(trap '' HUP INT QUIT TERM TSTP; exec sh -c 'echo "$PPID"')
  touch -r "$k_stamp" "$k_stamp.seen"
  k_silent=0
  while :; do
    # A hangup ends this sleep early.
    sleep 1
    remember
    # Killed without a word, or told to end by who took the file away.
    [ -e "$k_stamp" ] && kill -0 "$$" 2> /dev/null || k_silent=10
    if [ "$k_silent" -ge 10 ]; then :
    elif [ "$k_stamp" -nt "$k_stamp.seen" ] || [ "$k_stamp" -ot "$k_stamp.seen" ]; then
      touch -r "$k_stamp" "$k_stamp.seen"
      k_silent=0
    else k_silent=$((k_silent + 1)); fi
    [ "$k_silent" -lt 10 ] || { finish "$k_me"; rm -f "$k_stamp.seen"; kill -KILL "$$"; exit; }
  done
) < /dev/null > /dev/null 2>&1 &
k_watch=$!
trap ':' HUP TERM
"$@"
k_code=$?
{ kill -KILL "$k_watch"; finish ''; rm -f "$k_stamp.seen"; } > /dev/null 2>&1
exit "$k_code"
`;

/**
 * Starts a supervisor on the terminal of the channel. The terminal came without its rules, and the
 * program finds them as usual.
 */
export const startTerminal = (
  command: HostCommand,
  place: PosixPlace,
  options: { mark: string; stamp: string; under: readonly string[] },
) => `stty ${NO_RULES} 2> /dev/null
${whole(`${TAKE_TERMINAL}
${preamble(command, place, options.mark)}${folder(place.run)}( set -C; : > ${q(options.stamp)} ) 2> /dev/null || fail run
stty ${ALL_RULES} 2> /dev/null
umask "$k_mask"
PATH=$k_want
printf '%s\\n' "$k_mark"
exec ${words([...options.under, ...command.argv])}`)}`;
