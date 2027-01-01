import { q } from '../install/shell';
import { whole } from '../posix/job-scripts';
import { speak } from '../posix/preamble';
import { FRESH } from './git-script';

/**
 * What a command of an agent changed on a host (L09 §5.15). The system keeps the time of each
 * change of a file, and no program can set that one back. A folder that is moved takes files along
 * that did not change, so the folders are noted before the command, each with its inode.
 *
 * `$k_box` has the folders to look at in `w` and the ones to leave out in `q`, one on each line.
 */

/** A folder whose name takes two lines is one of its own kind: nobody can say where it is. */
export const NOTES = `k_lf='
'
folders() {
  while IFS= read -r k_at; do
    [ -d "$k_at" ] || continue
    LC_ALL=C find "$k_at" -type d -path "*$k_lf*" -prune -exec /bin/sh -c \\
      'set -- $(ls -di -- "$1") && printf "odd %s\\\\n" "$1"' koda {} \\; \\
      -o -type d -exec ls -di -- {} + 2> /dev/null
  done < "$k_box/w" | LC_ALL=C sort -u
}
`;

/** Notes the folders and becomes the command. Its arguments are those of the sandbox, without it. */
const NOTE_LAUNCH = `k_box=$1
shift
k_mask=$(umask)
k_want=$PATH
PATH=/usr/bin:/bin:$PATH
umask 077
${NOTES}
mkdir "$k_box" && : > "$k_box/w" && : > "$k_box/q"
while [ "$1" != -- ]; do
  printf '%s\\n' "$2" >> "$k_box/$1"
  shift 2
done
shift
folders > "$k_box/was"
umask "$k_mask"
PATH=$k_want
exec "$@"
`;

export const noteLaunch = (
  box: string,
  argv: readonly string[],
  look: { roots: readonly string[]; quiet: readonly string[] },
): string[] => [
  '/bin/sh',
  '-c',
  NOTE_LAUNCH,
  'koda',
  box,
  ...look.roots.flatMap((path) => ['w', path]),
  ...look.quiet.flatMap((path) => ['q', path]),
  '--',
  ...argv,
];

/**
 * `sha256sum` of many files. GNU marks a line whose name has a line break and writes two signs for
 * it. The one of macOS and of BusyBox does not, so the name would be lost (R5246). Such a name is
 * therefore written here, in the way of GNU, whatever the program does.
 */
const SUMS = String.raw`k_sum=$1; shift
k_nl='
'
k_cr=$(printf '\r')
case "$*" in *\\* | *"$k_nl"* | *"$k_cr"*) ;; *) exec $k_sum "$@" ;; esac
k_code=0
for k_f; do
  shift
  case $k_f in
    *\\* | *"$k_nl"* | *"$k_cr"*)
      [ -f "$k_f" ] || continue
      k_h=$(cat -- "$k_f" | $k_sum) || k_code=1
      k_n=$(printf '%s\n' "$k_f" | sed 's/\\/\\\\/g' | sed '$!s/$/\\n/' | tr -d '\n')
      printf '\\%s  %s\n' "$(printf %s "$k_h" | cut -c1-64)" "$k_n" ;;
    *) set -- "$@" "$k_f" ;;
  esac
done
[ "$#" -eq 0 ] || $k_sum "$@" || k_code=1
exit "$k_code"`;

/**
 * One line for each file that is new, was written or came with a folder, as `sha256sum` writes it,
 * and at the end a word whether this is all of them.
 */
export const changedFiles = (box: string, mark: string) =>
  whole(`${speak(mark)}k_box=${q(box)}
umask 077
[ -f "$k_box/was" ] || fail lost
${NOTES}
folders > "$k_box/now"
${FRESH}if command -v sha256sum > /dev/null 2>&1; then k_sum=sha256sum
elif command -v shasum > /dev/null 2>&1; then k_sum='shasum -a 256'
else fail sum
fi
set --
while IFS= read -r k_p; do
  set -- "$@" -path "$(printf '%s\\n' "$k_p" | sed 's/[][*?\\]/\\\\&/g')" -prune -o
done < "$k_box/q"
# Everything below a folder that is left out begins with its name.
quiet() {
  while IFS= read -r k_q; do case $1/ in "$k_q"/*) return 0 ;; esac; done < "$k_box/q"
  return 1
}
if find "$k_box/was" -cnewer "$k_box/was" > /dev/null 2>&1; then
  later() { LC_ALL=C find "$@" -type f -cnewer "$k_box/was" -print0; }
else
  # A small system knows no such question. A second is as close as it gets.
  k_since=$(stat -c %Y "$k_box/was") || fail find
  later() {
    LC_ALL=C find "$@" -type f -exec /bin/sh -c 'k_t=$1; shift
      for k_f; do [ "$(stat -c %Z "$k_f")" -lt "$k_t" ] || printf "%s\\0" "$k_f"; done' koda "$k_since" {} +
  }
fi
{
  while IFS= read -r k_at; do [ ! -d "$k_at" ] || later "$k_at" "$@"; done < "$k_box/w"
  fresh "$k_box/was" < "$k_box/now" | while IFS= read -r k_l; do
    k_l=\${k_l#"\${k_l%%[! ]*}"}
    k_p=\${k_l#* }
    case $k_p in
      /*) quiet "$k_p" || LC_ALL=C find "$k_p" "$@" -type f -print0 ;;
      *) echo odd >&2 ;;
    esac
  done
} 2> "$k_box/why" | LC_ALL=C xargs -0 /bin/sh -c ${q(SUMS)} koda "$k_sum" 2>> "$k_box/why"
# A file may be gone by now. Whatever else went wrong leaves a file out that nobody hears of.
if grep -qv 'No such file or directory' "$k_box/why"; then fail odd; fi
printf '%s done\\n' "$k_mark"
exit 0`);
