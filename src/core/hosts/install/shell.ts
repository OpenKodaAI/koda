import * as z from 'zod';
import { quoted } from '../../kernel';

/**
 * Pieces of the scripts that a POSIX host runs (L24b §5.5). The script itself is the input of
 * `/bin/sh -s`, so every command that could read input gets `/dev/null`, and every value goes in
 * through `q`. The answer is one line that starts with a word nobody else knows: a login file may
 * print what it likes before it.
 */

/** One word for `sh`, whatever it holds. */
export const q = quoted;

export const PortSchema = z.coerce.number().int().min(1).max(65_535);
export const VersionSchema = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/);
export const NamespaceSchema = z.string().regex(/^[0-9A-Za-z]{26}$/);
/** Paths come back from the host. They are used for uploads, so only a plain full path passes. */
export const HostPathSchema = z
  .string()
  .min(2)
  .max(1_024)
  // eslint-disable-next-line no-control-regex -- a path with a control character is refused
  .regex(/^\/[^\u0000-\u001f\u007f]*$/);

/** Why a script stopped. `failed` stands for everything else. */
export const REASONS = [
  'denied',
  'disk_full',
  'glibc',
  'home',
  'incomplete',
  'library',
  'link',
  'mismatch',
  'missing',
  'newer',
  'no_curl',
  'no_gzip',
  'no_manager',
  'no_script',
  'no_sha256',
  'no_tar',
  'node',
  'noexec',
  'not_detachable',
  'not_enabled',
  'not_ours',
  'not_runnable',
  'read_only',
  'running',
  'download',
  'failed',
] as const;
export type Reason = (typeof REASONS)[number];

/** `why` turns the message of a failed command into a reason. Messages are in the C locale. */
export const prelude = (mark: string) => `set -u
umask 077
LC_ALL=C
export LC_ALL
say() { printf '%s %s\\n' ${q(mark)} "$*"; }
die() { say "fail $1"; exit 0; }
why() {
  case $1 in
    *'Read-only file system'*) die read_only ;;
    *'No space left'* | *[Qq]uota*) die disk_full ;;
    *'GLIBC_'*' not found'* | *'GLIBCXX_'*' not found'*) die glibc ;;
    *'loading shared librar'*) die library ;;
    *'ermission denied'*) die denied ;;
  esac
  die "$2"
}
sha256() {
  if command -v sha256sum > /dev/null 2>&1; then sha256sum < "$1"
  elif command -v shasum > /dev/null 2>&1; then shasum -a 256 < "$1"
  elif command -v openssl > /dev/null 2>&1; then openssl dgst -sha256 -r < "$1"
  else echo none
  fi | cut -c1-64
}
# A folder of ours: no link, our own, and closed to everyone else.
folder() {
  [ ! -h "$1" ] || die link
  [ -d "$1" ] || { e=$(mkdir "$1" 2>&1) || [ -d "$1" ] || why "$e" failed; }
  [ -O "$1" ] || die not_ours
  e=$(chmod 700 "$1" 2>&1) || why "$e" failed
}
# \`~/.koda\` itself may be a link to a bigger disk. What it leads to must be ours.
root() {
  case $HOME in /*) ;; *) die home ;; esac
  [ -d "$HOME/.koda" ] || { e=$(mkdir "$HOME/.koda" 2>&1) || [ -d "$HOME/.koda" ] || why "$e" home; }
  cd -P "$HOME/.koda" 2> /dev/null || die denied
  [ -O . ] || die not_ours
  e=$(chmod 700 . 2>&1) || why "$e" failed
}
# With a hash the mark has to name it. Without one it only has to be there.
complete() {
  [ ! -h "$1" ] && [ -d "$1" ] && [ -f "$1/.complete" ] && [ ! -h "$1/.complete" ] || return 1
  read -r found < "$1/.complete" || return 1
  if [ -n "$2" ]; then [ "$found" = "$2" ]; else [ "\${#found}" -eq 64 ]; fi
}
`;

/**
 * When a process began, as a number of the platform: clock ticks since the start of the host on
 * Linux, seconds of the clock elsewhere. A process id with another number is another process.
 */
export const STARTED = `started() {
  if [ -r "/proc/$1/stat" ]; then
    awk '{ sub(/^.*[)] /, ""); print $20 }' "/proc/$1/stat" 2> /dev/null
  else
    stamp=$(LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2> /dev/null | sed 's/ *$//')
    [ -n "$stamp" ] && LC_ALL=C date -ju -f '%a %b %e %T %Y' "$stamp" '+%s' 2> /dev/null
  fi
}
`;

export type Answer = { ok: true; words: string } | { ok: false; reason: Reason };

/** The last line with the mark. Undefined when the script ended before it could answer. */
export function answerOf(stdout: string, mark: string): Answer | undefined {
  const line = stdout
    .split('\n')
    .filter((text) => text.startsWith(mark + ' '))
    .at(-1)
    ?.slice(mark.length + 1);
  if (line === undefined) return undefined;
  if (line === 'ok' || line.startsWith('ok ')) return { ok: true, words: line.slice(3) };
  const reason = z.enum(REASONS).safeParse(line.replace(/^fail /, ''));
  return { ok: false, reason: reason.success ? reason.data : 'failed' };
}
