/**
 * Where denied paths lead, in the words of `sh` (L09 §5.9, R5346, R5440). A command can take a
 * link on such a way away while another one starts. So the notes of the commands that are still there
 * count like the links themselves: each wrote `ways` into its folder before it ran, no command can
 * write there, and the file goes away when the links are back.
 *
 * Needs `below`, `fresh`, `$k_nl`, and `$k_box` with the denied paths in `d`.
 */
export const WAYS_SCRIPT = `
# The links in the notes of all commands of this user that are still there, also those of another
# desktop, each once and the oldest first. What was read before stays.
told() {
  set -- "\${k_box%/*}"/*.box/ways
  case $k_box in */n/*/run/*) set -- "$@" "\${k_box%/run/*}"/../*/run/*.box/ways ;; esac
  {
    [ ! -f "$k_box/told" ] || cat "$k_box/told"
    for k_f; do [ ! -f "$k_f" ] || cat "$k_f"; done
  } 2> /dev/null | LC_ALL=C awk '/^L / { l = $0; next } /^T / && !((l, $0) in s) { s[l, $0] = 1; print l; print }'
}
# Reads paths: F a folder on the way, L and T a link and where it leads, E where the path ends. With
# an argument it follows the notes instead of the disk, and writes the other ways into \`more\`.
walk() {
  while IFS= read -r k_p; do
    k_d=
    k_n=0
    while [ -n "$k_p" ]; do
      k_c=\${k_p%%/*}
      case $k_p in */*) k_p=\${k_p#*/} ;; *) k_p= ;; esac
      case $k_c in
        '' | .) continue ;;
        ..) k_d=\${k_d%/*}; continue ;;
      esac
      k_up=$k_d
      k_d=$k_d/$k_c
      k_t=
      [ ! -h "$k_d" ] || k_t=$(readlink "$k_d") || k_t=
      case $k_t in *"$k_nl"*) return 1 ;; esac
      k_was=
      while IFS= read -r k_l && IFS= read -r k_r; do
        [ "$k_l" = "L $k_d" ] || continue
        k_r=\${k_r#T }
        [ -n "$k_was" ] || k_was=$k_r
        [ "$k_r" = "$k_was" ] || other "$k_r" "$1"
      done < "$k_box/told"
      # The oldest note says what is made again: what is there now can be the work of a command.
      k_l=\${k_was:-$k_t}
      [ -z "$k_l" ] || ! below "$k_d" || printf 'L %s\\nT %s\\n' "$k_d" "$k_l"
      if [ -n "$1" ] && [ -n "$k_was" ]; then
        [ -z "$k_t" ] || [ "$k_t" = "$k_was" ] || other "$k_t" "$1"
        k_t=$k_was
      fi
      if [ -n "$k_t" ]; then
        k_n=$((k_n + 1))
        # It leads around in a circle, so nobody reads anything there.
        [ "$k_n" -le 40 ] || continue 2
        case $k_t in /*) k_d= ;; *) k_d=$k_up ;; esac
        k_p=$k_t/$k_p
      elif [ -d "$k_d" ]; then
        # The denied path has its own place.
        [ -z "$k_p" ] || ! below "$k_d" || printf 'F %s\\n' "$k_d"
      else
        k_d=$k_d\${k_p:+/$k_p}
        break
      fi
    done
    [ -n "$k_d" ] || return 1
    printf 'E %s\\n' "\${k_d%/}"
  done
}
other() {
  [ -n "$2" ] || return 0
  case $1 in /*) printf '%s\\n' "$1/$k_p" ;; *) printf '%s\\n' "$k_up/$1/$k_p" ;; esac >> "$k_box/more"
}
# Everything about the paths in \`d\`, into \`way\`. The notes are read again afterwards: a command that
# began meanwhile may have taken a link away before this came to it.
ways() {
  : > "$k_box/told"
  k_i=0
  told > "$k_box/told.new"
  while ! cmp -s "$k_box/told" "$k_box/told.new" || [ "$k_i" -eq 0 ]; do
    mv "$k_box/told.new" "$k_box/told"
    k_i=$((k_i + 1))
    [ "$k_i" -le 20 ] || return 1
    walk '' < "$k_box/d" > "$k_box/way" || return 1
    if [ -s "$k_box/told" ]; then
      cat "$k_box/d" > "$k_box/todo"
      : > "$k_box/seen"
      k_j=0
      while [ -s "$k_box/todo" ]; do
        k_j=$((k_j + 1))
        [ "$k_j" -le 20 ] || return 1
        cat "$k_box/todo" >> "$k_box/seen"
        : > "$k_box/more"
        walk notes < "$k_box/todo" >> "$k_box/way" || return 1
        LC_ALL=C sort -u "$k_box/more" | fresh "$k_box/seen" > "$k_box/todo"
      done
    fi
    told > "$k_box/told.new"
  done
}
`;
