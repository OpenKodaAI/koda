import { q } from '../install/shell';

/**
 * What a denied path needs besides its own name, in the words of `sh` (L09 §5.9). A sandbox closes a
 * path, so the content must not get another one: not by a folder above it that is moved (R5345),
 * not by a link on the way that is taken away (R5346), and not by a second name of the same file.
 */

/**
 * Adds files to a list, each with its inode. A name that takes two lines cannot be written there, so
 * its line says `odd`.
 */
export const MANY = String.raw`k_to=$1; shift
k_nl='
'
case "$*" in *"$k_nl"*) ;; *) QUOTING_STYLE=literal exec ls -di -- "$@" >> "$k_to" ;; esac
for k_f; do
  case $k_f in
    *"$k_nl"*) set -- $(ls -di -- "$k_f" | head -n 1); printf '%s odd\n' "$1" ;;
    *) QUOTING_STYLE=literal ls -di -- "$k_f" ;;
  esac
done >> "$k_to"
`;

/** Pairs of lines: the protected file, or nothing when its name is odd, and another file. */
const PAIRS = `{ sub(/^ */, ""); k_i = $1; k_p = substr($0, length(k_i) + 2) }
FILENAME == ARGV[1] { name[k_i, ++count[k_i]] = k_p; next }
!(k_i in count) { next }
k_p == "odd" { print "odd"; print "odd"; next }
{
  for (k_j = 1; k_j <= count[k_i]; k_j++) {
    if (name[k_i, k_j] == k_p) continue
    print (name[k_i, k_j] == "odd" ? "" : name[k_i, k_j])
    print k_p
  }
}
`;

export const DENIED_SCRIPT = `k_pairs=${q(PAIRS)}
within() {
  while IFS= read -r k_at; do
    case $2 in "$k_at" | "$k_at"/*) return 0 ;; esac
  done < "$k_box/$1"
  return 1
}
# The other names, in the folders of the command, of all files at or below the paths of a list. One
# inode number can be there on each disk, so the two are compared.
others() {
  [ -s "$k_box/many" ] || return 0
  k_list=$1
  : > "$k_box/own"
  set --
  while IFS= read -r k_p; do
    set -- "$@" -path "$(printf '%s\\n' "$k_p" | sed 's/[][*?\\\\]/\\\\&/g')" -prune -o
  done < "$k_box/k"
  sorted "$k_list" | while IFS= read -r k_p; do
    LC_ALL=C find "$k_p" "$@" -type f -links +1 -exec /bin/sh -c "$k_many" koda "$k_box/own" {} + 2> /dev/null
  done
  [ -s "$k_box/own" ] || return 0
  LC_ALL=C awk "$k_pairs" "$k_box/own" "$k_box/many" > "$k_box/pairs" &&
    ! grep -qx odd "$k_box/pairs" || return 1
  while IFS= read -r k_p && IFS= read -r k_t; do
    [ -z "$k_p" ] || [ "$k_p" -ef "$k_t" ] || continue
    within "$k_list" "$k_t" || printf '%s\\n' "$k_t"
  done < "$k_box/pairs" | LC_ALL=C sort -u
}
`;
