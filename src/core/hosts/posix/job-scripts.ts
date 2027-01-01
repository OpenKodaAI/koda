import { GIT_SCRIPT } from '../agentless/git-script';
import { DOORS } from '../agentless/names';
import { q, STARTED } from '../install/shell';
import type { HostCommand, HostIdentity } from '../ports';
import { preamble, speak, words } from './preamble';

/**
 * A command that outlives its connection (L24b §5.6). It leads a process group of its own, its
 * outputs go to two files, and a second shell gives the files to the channel for as long as there
 * is one.
 */

/**
 * Puts the channel aside and takes nothing in its place. `>&` and not `<&`: the shell of macOS (bash
 * 3.2) reads its script from there, and two inputs would share one buffer that it frees twice.
 * A redirection long after it then aborts, or never ends (R5242).
 */
export const keepInput = (as: number) => `exec ${as}>&0 < /dev/null`;

/** What is kept of each output. */
export const OUTPUT_BYTES = 8 * 1024 * 1024;

export interface PosixPlace {
  /** `linux`, `darwin` or another system. */
  os: string;
  /** What the login shell of the user searches. */
  path: string | null;
  /** The folder of the running commands, as its full path. */
  run: string;
}
export const NAP = `nap() { sleep "$1" 2> /dev/null || sleep 1; }
`;

/**
 * Starts a program in a process group of its own, in the background. Its input is the descriptor 3:
 * without job control `sh` gives a background command an empty one. Job control ends with that one
 * start: each later program would get a group too, and where bash 3.2 cannot give it one, it says so
 * in the middle of the output of the command.
 */
export const GROUPED = `grouped() {
  if command -v setsid > /dev/null 2>&1; then setsid "$@" <&3 3<&- & else set -m; "$@" <&3 3<&- & set +m; fi
}
`;

/** Whether this shell leads its group: a stop goes to a whole group, so it must be the right one. */
const LEADS = `leads() {
  if [ -r "/proc/$$/stat" ]; then
    [ "$(awk '{ sub(/^.*[)] /, ""); print $3 }' "/proc/$$/stat")" = "$$" ]
  else
    [ "$(ps -o pgid= -p "$$" | tr -d ' ')" = "$$" ]
  fi
}
`;

/**
 * Its arguments are the name of its files, the mask for new files, the search path and the command.
 * What it reads and writes itself is private. The command sees none of it, only its own streams.
 *
 * `keep` writes each piece of a pipe at once, with one `cat` for all of it. No size may be asked of
 * a program: the `dd` of macOS and of Ubuntu 26.04 then waits for a full block, and so does the
 * `head` of others, and a command that goes on would say nothing (R5439, R5413). The system itself
 * ends the file at the limit. Its unit is 512 bytes for POSIX and 1,024 for the `sh` of macOS, so
 * a first write asks, into a file that nobody follows. At the limit `keep` goes on reading: a
 * command is not stopped because it says too much.
 */
export const WRAPPER = `k_base=$1
k_mask=$2
k_want=$3
shift 3
umask 077
${STARTED}${LEADS}
leads || exit 125
: > "$k_base.out" && : > "$k_base.err" && mkfifo "$k_base.o" "$k_base.e" || exit 125
( trap '' XFSZ; ulimit -f 1 && printf %1024s x > "$k_base.status.tmp" ) 2> /dev/null
k_unit=$(($(wc -c < "$k_base.status.tmp")))
keep() {
  if [ "$k_unit" -gt 0 ]; then
    ( trap '' XFSZ; ulimit -f "$((${OUTPUT_BYTES} / k_unit))"; cat > "$1" ) 2> /dev/null
  else
    dd bs=65536 count=${OUTPUT_BYTES / 65536} conv=notrunc > "$1" 2> /dev/null
  fi || [ "$(($(wc -c < "$1")))" -ge ${OUTPUT_BYTES} ] || : > "$k_base.full"
  cat > /dev/null
}
printf '%s %s\\n' "$$" "$(started "$$")" > "$k_base.pid.tmp" && mv "$k_base.pid.tmp" "$k_base.pid" || exit 125
k_in=/dev/null
[ ! -f "$k_base.in" ] || k_in=$k_base.in
( trap '' HUP INT TERM; keep "$k_base.out" < "$k_base.o" ) &
( trap '' HUP INT TERM; keep "$k_base.err" < "$k_base.e" ) &
( umask "$k_mask"; PATH=$k_want; exec "$@" ) < "$k_in" > "$k_base.o" 2> "$k_base.e" &
k_child=$!
trap '' HUP INT TERM
wait "$k_child"
k_code=$?
wait
rm -f "$k_base.o" "$k_base.e" "$k_base.in"
printf '%s\\n' "$k_code" > "$k_base.status.tmp" && mv "$k_base.status.tmp" "$k_base.status"
exit "$k_code"
`;

/**
 * Ends this shell, or the child that is named, once the channel is gone. Without a terminal nobody
 * is told that: only its input ends.
 */
const watchChannel = (victim: string) => `( cat <&5 > /dev/null; kill ${victim} ) > /dev/null 2>&1 &
k_watch=$!
exec 5<&-
`;

/**
 * Gives the two files to the channel, each from its offset, until the command has ended and both
 * were read to their end. The last line says how it ended.
 */
const follow = (from: { out: number; err: number }) => `
printf '%s %s %s\\n' "$k_mark" "$k_pid" "$k_began" >&2
printf '%s\\n' "$k_mark"
${keepInput(5)}
${watchChannel('"$$"')}trap 'kill "$k_watch" 2> /dev/null' EXIT
exec 3< "$k_base.out" 4< "$k_base.err" || exit 0
[ ${from.out} -eq 0 ] || dd bs=1 count=0 skip=${from.out} <&3 2> /dev/null
[ ${from.err} -eq 0 ] || dd bs=1 count=0 skip=${from.err} <&4 2> /dev/null
k_n=0
while :; do
  k_over=
  [ ! -f "$k_base.status" ] && kill -0 "$k_pid" 2> /dev/null || k_over=1
  cat <&3 && cat <&4 >&2 || exit 0
  [ -z "$k_over" ] || break
  k_n=$((k_n + 1))
  if [ "$k_n" -lt 20 ]; then nap 0.02; elif [ "$k_n" -lt 100 ]; then nap 0.1; else nap 0.25; fi
done
k_code=lost
[ ! -f "$k_base.status" ] || read -r k_code < "$k_base.status"
k_full=
[ ! -f "$k_base.full" ] || k_full=full
printf '%s end %s %s\\n' "$k_mark" "$k_code" "$k_full" >&2
exit 0
`;

export const folder = (run: string) => `k_run=${q(run)}
[ -d "$k_run" ] && [ ! -h "$k_run" ] && [ -O "$k_run" ] || fail run
`;

/** The braces make `sh` read all of it before any of it runs. */
export const whole = (text: string) => `{\n${text}\n}\n`;

/**
 * A command of Koda itself. It ends with its channel, and no file is written for it. Its input is
 * the first `input` bytes of the channel. The end of the channel comes after them.
 */
export const runPlain = (command: HostCommand, place: PosixPlace, mark: string, input = 0) => {
  const run = `( umask "$k_mask"; PATH=$k_want; exec ${words(command.argv)} )`;
  const without = `${run} 5<&- &
k_child=$!
${watchChannel('"$k_child"')}`;
  // The pipe has a name only until both of its ends are open.
  const from = `mkfifo "$k_pipe" && exec 6<> "$k_pipe" 7< "$k_pipe" && rm -f -- "$k_pipe" || fail run
${run} <&7 5<&- 6>&- 7<&- &
k_child=$!
( head -c ${input} <&5 >&6; exec 6>&-; cat <&5; kill "$k_child" ) 7<&- > /dev/null 2>&1 &
k_watch=$!
exec 5<&- 6>&- 7<&-
`;
  // Another command can see the name for a moment, so it is not the whole mark.
  const pipe = `${folder(place.run)}k_pipe="$k_run/"${q(mark.slice(0, 21))}\n`;
  return whole(`${preamble(command, place, mark)}${input > 0 ? pipe : ''}${keepInput(5)}
printf '%s\\n' "$k_mark"
printf '%s\\n' "$k_mark" >&2
${input > 0 ? from : without}wait "$k_child"
k_code=$?
kill "$k_watch" 2> /dev/null
exit "$k_code"`);
};

export const startJob = (command: HostCommand, place: PosixPlace, id: string, mark: string) =>
  whole(`${preamble(command, place, mark)}${folder(place.run)}k_base="$k_run/"${q(id)}
${NAP}${GROUPED}exec 3< /dev/null
grouped /bin/sh -c ${q(WRAPPER)} koda "$k_base" "$k_mask" "$k_want" ${words(command.argv)} > /dev/null 2>&1
k_own=$!
exec 3<&-
while [ ! -f "$k_base.pid" ]; do
  kill -0 "$k_own" 2> /dev/null || [ -f "$k_base.pid" ] || fail start
  nap 0.01
done
read -r k_pid k_began < "$k_base.pid"
${follow({ out: 0, err: 0 })}`);

export const followJob = (
  place: PosixPlace,
  id: string,
  from: { out: number; err: number },
  mark: string,
) =>
  whole(`${speak(mark)}${folder(place.run)}k_base="$k_run/"${q(id)}
${NAP}read -r k_pid k_began 2> /dev/null < "$k_base.pid" || fail lost
${follow(from)}`);

/**
 * What became of commands: `exited`, `alive` or `lost`, one line for each with its process. The
 * start time decides whether a process with the id is still the one that was started.
 */
export const LOOK = `look() {
  k_pid= k_began= k_state=lost
  if [ -f "$k_run/$1.pid" ]; then read -r k_pid k_began < "$k_run/$1.pid"; fi
  if [ -f "$k_run/$1.status" ]; then k_state=exited
  elif [ -n "$k_began" ] && [ "$(started "$k_pid")" = "$k_began" ]; then k_state=alive; fi
  printf '%s job %s %s %s %s\\n' "$k_mark" "$1" "$k_state" "\${k_pid:-0}" "\${k_began:-0}"
}
`;

export const inspectJobs = (place: PosixPlace, ids: readonly string[], mark: string) =>
  whole(
    `${speak(mark)}${STARTED}${LOOK}${folder(place.run)}for k_id in ${words(ids)}; do look "$k_id"; done`,
  );

/**
 * Ends the group of one process: a request first, and no question once the time is over. It looks
 * at the start time before it sends anything. A group keeps its id while it has a member, so what
 * the first one leaves behind is found too.
 */
export const stopGroup = (at: HostIdentity, graceMs: number, mark: string) =>
  whole(`${speak(mark)}${NAP}${STARTED}k_pid=${at.pgid}
[ "$(started "$k_pid")" = ${q(String(at.startTime))} ] || fail gone
k_to=-$k_pid
kill -0 "$k_to" 2> /dev/null || k_to=$k_pid
kill -TERM "$k_to" 2> /dev/null
k_n=0
while [ "$k_n" -lt ${Math.ceil(graceMs / 100)} ] && kill -0 "$k_to" 2> /dev/null; do
  nap 0.1
  k_n=$((k_n + 1))
done
kill -KILL "$k_to" 2> /dev/null
printf '%s ended\\n' "$k_mark"`);

/** The names of the files of one command. */
const FILES = 'pid pid.tmp status status.tmp out err in o e full hb hb.seen';

/**
 * Takes away what was around one command, in the folder of this desktop on the host. A sandbox whose
 * own shell was killed has not looked at the Git metadata yet, so that comes first. The
 * folder stays while a link to a denied path is not back (R5440).
 */
export const UNBOX = `unbox() {
  k_box=$k_run/$1.box
  [ ! -d "$k_box" ] || [ -h "$k_box" ] || { finish && rm -rf "$k_box"; }
  k_door=\${1#"\${1%??????????}"}
  rm -rf "$k_run/../${DOORS}/$k_door"
}
`;

export const discardJobs = (place: PosixPlace, ids: readonly string[]) =>
  whole(`fail() { exit 0; }
${folder(place.run)}${GIT_SCRIPT}${UNBOX}for k_id in ${words(ids)}; do
  for k_end in ${FILES}; do rm -f "$k_run/$k_id.$k_end"; done
  unbox "$k_id"
done`);
