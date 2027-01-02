/**
 * What stands for a denied path that is not there yet (L09 §5.9, R5617), in the words of `sh`. A
 * sandbox of Linux closes only what exists. So an empty file or folder is put there while a command
 * runs. The command can neither write nor replace it, and what a person writes into it meanwhile
 * stays where it is, closed to this command and to the next ones.
 *
 * `stands` in the folder of the command has each of them after an `S`, and after an `F` a folder that
 * was made above one. The last command that has it on its list takes it away, when nobody used it.
 */

/** The time of change that tells an empty file of Koda from one of a person. */
const STAMP = '200102030405.06';

/** Needed wherever a command is over, also by a script that only clears up. */
export const UNSTAND = `
# The notes of all commands of this user but this one, also those of another desktop.
notes() {
  set -- "\${k_box%/*}"/*.box/stands
  case $k_box in */n/*/run/*) set -- "$@" "\${k_box%/run/*}"/../*/run/*.box/stands ;; esac
  for k_f; do
    [ ! -f "$k_f" ] || [ "$k_f" -ef "$k_box/stands" ] || cat "$k_f"
  done 2> /dev/null
}
stood() {
  [ ! -h "$1" ] && [ -n "$(find "$1" -prune \\( -type d -o -type f -size 0 \\) ! -newer "$k_box/stamp" 2> /dev/null)" ] &&
    [ -z "$(find "$k_box/stamp" -newer "$1" 2> /dev/null)" ]
}
unstand() {
  [ -s "$k_box/stands" ] || return 0
  # Its own note goes first: of two commands that end together, the later one finds none.
  mv "$k_box/stands" "$k_box/stood" || return 0
  LC_ALL=C sort -r "$k_box/stood" | while IFS= read -r k_p; do
    ! notes | grep -qxF -- "$k_p" || continue
    case $k_p in
      'S '*) ! stood "\${k_p#S }" || rmdir "\${k_p#S }" || rm -f "\${k_p#S }" ;;
      'F '*) rmdir "\${k_p#F }" ;;
    esac
  done 2> /dev/null
}
`;

/**
 * The entries of the list that are folders. A program that finds a file there says that the folder
 * cannot be made. Every other name is a file: \`.env\`, \`.npmrc\`, \`credentials\`.
 */
const FOLDERS = [
  ...['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.terraform.d', '.password-store', 'keyrings'],
  ...['gcloud', 'gh', 'glab-cli', 'op', '1Password', 'Bitwarden', 'PSReadLine'],
  ...['.claude', '.codex', '.copilot', 'github-copilot', '.gemini', '.grok', '.vibe', '.qwen'],
  ...['.kimi-code', '.minimax', '.minimax-code', 'opencode'],
  ...['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware', 'firefox'],
].join(' | ');

/**
 * Needs `below`, `led` and the answer of `ways`. It says 1 when nothing can stand there, and then the
 * command does not start.
 */
export const STAND = `
stand() {
  k_put=
  : > "$k_box/stands"
  sed -n 's/^L //p' "$k_box/way" "$k_box/told" > "$k_box/led"
  LC_ALL=C sed -n 's/^E //p' "$k_box/way" | LC_ALL=C sort -u > "$k_box/ends"
  while IFS= read -r k_p; do
    below "$k_p" && ! led "$k_p" && ! inside "$k_p" || continue
    [ -f "$k_box/stamp" ] || TZ=UTC0 touch -t ${STAMP} "$k_box/stamp" || return 1
    [ ! -e "$k_p" ] && [ ! -h "$k_p" ] || stood "$k_p" || continue
    put "$k_p"
  done < "$k_box/ends"
  [ ! -s "$k_box/stands" ] || notes | sed -n '/^F /p' >> "$k_box/stands"
}
# A folder that is denied is closed with everything in it.
inside() {
  while IFS= read -r k_e; do
    case $1 in "$k_e"/*) return 0 ;; esac
  done < "$k_box/ends"
  return 1
}
# The note comes before the look, so whoever takes it away at this moment is seen, or sees the note.
put() {
  k_up=\${1%/*}
  [ -d "$k_up" ] || [ ! -e "$k_up" ] || return 0
  k_m=$1
  while [ "$k_m" != "\${k_m%/*}" ] && [ ! -e "\${k_m%/*}" ]; do k_m=\${k_m%/*}; done
  if [ ! -d "$k_up" ]; then
    # A hidden folder is one of settings, which programs share. Another one is the command's to make.
    case \${k_m##*/} in .*) below "$k_m" || return 0 ;; *) return 0 ;; esac
    k_f=$k_up
    while :; do
      printf 'F %s\\n' "$k_f"
      [ "$k_f" != "$k_m" ] || break
      k_f=\${k_f%/*}
    done >> "$k_box/stands"
    mkdir -p "$k_up" 2> /dev/null || return 0
  fi
  printf 'S %s\\n' "$1" >> "$k_box/stands"
  printf '%s\\n' "$1" >> "$k_box/q"
  [ ! -e "$1" ] && [ ! -h "$1" ] || return 0
  case \${1##*/} in
    ${FOLDERS}) mkdir "$1" ;;
    *) ( set -C; : > "$1" ) ;;
  esac 2> /dev/null && TZ=UTC0 touch -t ${STAMP} "$1" 2> /dev/null && k_put=1
  return 0
}
`;
