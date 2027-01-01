import { q } from '../install/shell';
import { MANY } from './denied-script';
import { UNSTAND } from './stand-script';

/**
 * The names of Git on a host that a confined command may not make its own (L09 §5.9, §5.10). It is
 * the work of `core/sandbox/git-*.ts` in the words of `sh`, so it goes on when this computer is gone.
 *
 * Everything is in the folder of the command, `$k_box`: `w` holds the folders it may write, one on
 * each line. The names in these scripts begin with `k_`, because the command has its own.
 */

/** What Git reads its commands from, and what leads it to other files of that kind. */
const NAMES = 'config config.worktree hooks info commondir gitdir';

/**
 * Moves one entry into a new folder beside it. The folder is entered first and compared by its own
 * name, so a link that was put into the path meanwhile leads nowhere. Nothing is deleted. A second
 * argument is where a link in that place led, which is made again.
 */
const ISOLATE = `k_dir=\${1%/*}
cd -P -- "\${k_dir:-/}" 2> /dev/null || exit 0
[ "$(pwd -P; printf x)" = "$k_dir
x" ] || exit 0
k_name=./\${1##*/}
if [ -e "$k_name" ] || [ -h "$k_name" ]; then
  k_to=$(mktemp -d ./.koda-quarantine-XXXXXX) && mv -- "$k_name" "$k_to/metadata" || exit 0
fi
[ -z "$2" ] || ln -sn -- "$2" "$k_name"
`;

/**
 * Only what a plain \`git init\` or \`git clone\` writes is left where it is. An include, a driver, a
 * helper or a word that is not known could run a program the next time that Git is used there.
 */
export const PASSIVE = `function known(s, k) { return index(" " keys[s] " ", " " k " ") > 0 }
BEGIN {
  keys["core"] = "repositoryformatversion filemode bare logallrefupdates ignorecase precomposeunicode symlinks protecthfs protectntfs autocrlf eol"
  keys["remote"] = "url fetch mirror promisor partialclonefilter tagopt"
  keys["branch"] = "remote merge rebase"
  keys["extensions"] = "objectformat refstorage worktreeconfig"
}
{
  sub(/\\r$/, "")
  gsub(/^[ \\t]+|[ \\t]+$/, "")
  if ($0 == "" || $0 ~ /^[#;]/) next
  if ($0 ~ /[\\\\\\r]/) exit bad = 1
  low = tolower($0)
  if (low == "[core]" || low == "[extensions]") { section = substr(low, 2, length(low) - 2); next }
  if (low ~ /^\\[(branch|remote) "[^"]+"\\]$/) { section = substr(low, 2, 6); next }
  if (low !~ /^[a-z0-9_-]+[ \\t]*=[ \\t]*[^ \\t]/) exit bad = 1
  key = low
  sub(/[ \\t]*=.*$/, "", key)
  if (!known(section, key)) exit bad = 1
  value = $0
  sub(/^[^=]*=[ \\t]*/, "", value)
  if (key == "url" && (value ~ /^[^\\/]*::/ || value ~ /^[-!|"]/)) exit bad = 1
}
END { exit bad }
`;

/** The lines of the input that a file does not have. */
export const FRESH = `fresh() {
  LC_ALL=C awk 'BEGIN { while ((getline k_l < ARGV[1]) > 0) k_s[k_l] = 1; ARGV[1] = "" } !($0 in k_s)' "$1"
}
`;

export const GIT_SCRIPT = `k_nl='
'
k_uid=$(id -u)
k_after=
k_isolate=${q(ISOLATE)}
k_passive=${q(PASSIVE)}
k_many=${q(MANY)}
${FRESH}${UNSTAND}isolate() { /bin/sh -c "$k_isolate" koda "$@" < /dev/null > /dev/null 2>&1; }
below() {
  while IFS= read -r k_at; do
    case $1 in "$k_at"/*) return 0 ;; esac
  done < "$k_box/w"
  return 1
}
entry() {
  if [ -h "$1" ]; then printf 'L %s\\nT %s\\n' "$1" "$(readlink "$1")"
  elif [ -e "$1" ]; then printf 'P %s\\n' "$1"
  fi
}
gitdir() (
  printf 'D %s\\n' "$1"
  for k_n in ${NAMES}; do entry "$1/$k_n"; done
  for k_n in "$1"/worktrees/*; do
    [ -d "$k_n" ] && [ ! -h "$k_n" ] || continue
    case $k_n in *"$k_nl"*) printf 'odd\\n'; continue ;; esac
    printf 'D %s\\n' "$k_n"
    for k_e in ${NAMES}; do entry "$k_n/$k_e"; done
  done
)
gitdirs() {
  gitdir "$1"
  [ -d "$1/modules" ] || return 0
  LC_ALL=C find "$1/modules" -type d \\( -name refs -o -name objects -o -name logs -o -name hooks \\
    -o -name info -o -name worktrees \\) -prune -o -type d \\( -path "*$k_nl*" -prune \\
    -exec printf 'odd\\n' \\; -o -print \\) 2> /dev/null | while IFS= read -r k_m; do
    case $k_m in odd) printf 'odd\\n' ;; "$1/modules") ;; *) gitdir "$k_m" ;; esac
  done
}
# Where a file called .git leads, when that is a folder which the command may write.
named() (
  k_to=$(head -c 8192 "$1" | sed -n '1s/^gitdir:[ 	]*//p')
  [ -n "$k_to" ] && cd -P -- "\${1%/*}" && cd -P -- "$k_to" || exit 0
  k_dir=$(pwd -P)
  below "$k_dir" && gitdirs "$k_dir"
  [ -f commondir ] && cd -P -- "$(head -c 8192 commondir | head -n 1)" || exit 0
  k_dir=$(pwd -P)
  below "$k_dir" && gitdirs "$k_dir"
) 2> /dev/null
# All of it: D a folder of Git, P a protected entry, L and T a link and where it leads. A name that
# takes two lines cannot be told apart from two names, and a closed folder of the user can be opened.
listed() {
  if [ -n "$k_after" ]; then set -- -path '*/.git/objects' -prune
  # The same walk says before the command which files have more than one name. Where the program
  # cannot write their lines itself, another one does, which takes three times as long.
  elif find "$k_box" -prune -printf '' 2> /dev/null; then
    set -- -type f -links +1 \\( -path "*$k_nl*" -fprintf "$k_box/many.odd" '%i odd\\n' \\
      -o -fprintf "$k_box/many.even" '%i %p\\n' \\) ! -name '*'
  else set -- -type f -links +1 -exec /bin/sh -c "$k_many" koda "$k_box/many" {} + ! -name '*'
  fi
  while IFS= read -r k_at; do
    LC_ALL=C find "$k_at" "$@" \\
      -o -type d -user "$k_uid" ! -perm -500 -exec printf 'odd\\n' \\; \\
      -o -name '.[gG][iI][tT]' \\( -path "*$k_nl*" -exec printf 'odd\\n' \\; -o -print \\) 2> /dev/null
    [ ! -f "$k_box/many.odd" ] || {
      cat "$k_box/many.odd" "$k_box/many.even" >> "$k_box/many" && rm "$k_box/many.odd" "$k_box/many.even"
    }
  done < "$k_box/w" | LC_ALL=C sort -u | while IFS= read -r k_p; do
    case $k_p in /*) ;; *) printf 'odd\\n'; continue ;; esac
    if [ -h "$k_p" ]; then entry "$k_p"
    elif [ -d "$k_p" ]; then gitdirs "$k_p"
    else
      entry "$k_p"
      # A file that came later may name any folder. It is put aside, and that folder is let be.
      [ ! -f "$k_p" ] || { [ -n "$k_after" ] && ! grep -qxF -- "$k_p" "$k_box/before"; } || named "$k_p"
    fi
  done
}
# Whether a new entry is one that Git makes by itself.
calm() (
  cd -P -- "\${1%/*}" 2> /dev/null || exit 1
  k_n=\${1##*/}
  [ ! -h "./$k_n" ] || exit 1
  case $k_n in
    hooks) [ -d ./hooks ] && [ -z "$(find ./hooks ! -path ./hooks ! \\( -type f -name '*.sample' \\) -print)" ] ;;
    info) [ -d ./info ] && [ -z "$(find ./info ! -path ./info ! \\( -type f -name exclude \\) -print)" ] ;;
    config)
      [ -f ./config ] && [ -n "$(find ./config -links 1 -size -512)" ] &&
        tr -d '\\000' < ./config | cmp -s - ./config && LC_ALL=C awk "$k_passive" ./config ;;
    *) exit 1 ;;
  esac
) 2> /dev/null
# What must not appear, and links that must lead where they led.
glance() {
  while IFS= read -r k_p; do
    [ ! -e "$k_p" ] && [ ! -h "$k_p" ] || isolate "$k_p"
  done < "$k_box/absent"
  while IFS= read -r k_p && IFS= read -r k_t; do
    [ "$(readlink "\${k_p#L }")" = "\${k_t#T }" ] || isolate "\${k_p#L }"
  done < "$k_box/links"
  # What leads to a denied path leads there again (R5346).
  while IFS= read -r k_p && IFS= read -r k_t; do
    [ "$(readlink "\${k_p#L }")" = "\${k_t#T }" ] || isolate "\${k_p#L }" "\${k_t#T }"
  done < "$k_box/ways"
}
# Whether the links on the way to denied paths are there. One whose folder is gone is not missed.
back() {
  [ -f "$k_box/ways" ] || return 0
  while IFS= read -r k_p && IFS= read -r k_t; do
    k_p=\${k_p#L }
    [ "$(readlink "$k_p")" = "\${k_t#T }" ] || [ ! -d "\${k_p%/*}" ] || return 1
  done < "$k_box/ways"
}
# After the command, and after one whose own shell could not do it. The notes stay while a link
# is not back, because the next command learns from them where a denied path is (R5440).
finish() {
  unstand
  [ -f "$k_box/before" ] || return 0
  k_after=1
  while IFS= read -r k_at; do
    # A folder that was closed when the command began kept it from starting, so these are its own.
    LC_ALL=C find "$k_at" -type d -user "$k_uid" ! -perm -700 -exec chmod u+rwx {} \\; 2> /dev/null
    LC_ALL=C find "$k_at" \\( -name '.[gG][iI][tT]' -o -path '*/.[gG][iI][tT]/modules/*' \\
      -o -path '*/.[gG][iI][tT]/worktrees/*' \\) -path "*$k_nl*" -prune \\
      -exec /bin/sh -c "$k_isolate" koda {} \\; < /dev/null > /dev/null 2>&1
  done < "$k_box/w"
  # Now that no folder is closed.
  glance
  listed > "$k_box/found"
  sed -n 's/^P //p' "$k_box/found" | fresh "$k_box/before" | while IFS= read -r k_p; do
    calm "$k_p" || isolate "$k_p"
  done
  sed -n 's/^L //p' "$k_box/links" > "$k_box/known"
  sed -n 's/^L //p' "$k_box/found" | fresh "$k_box/known" | while IFS= read -r k_p; do
    isolate "$k_p"
  done
  back || return 1
  rm -f "$k_box/before" "$k_box/ways"
}
`;
