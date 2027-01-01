/**
 * L24b §5.6, tier 2. The launcher owns group creation, the private run directory
 * ($1) and the reviewed argv ($2 onwards). Nothing received on stdin is shell text.
 * Its own variables are `k_…`: the command gets every variable that came from outside.
 */
export const POSIX_STREAM_SUPERVISOR = `
set -uf
set +m
k_mask=$(umask)
umask 077
[ "$#" -ge 2 ] || exit 125
k_run=$1
shift
case "$k_run" in /*) ;; *) exit 125 ;; esac
[ -d "$k_run" ] && [ ! -L "$k_run" ] || exit 125
case "$1" in /*) ;; *) exit 125 ;; esac
k_path=$PATH
PATH=/usr/bin:/bin
[ "$$" -gt 1 ] && [ "$(ps -o pgid= -p "$$" | tr -d ' ')" = "$$" ] || exit 125

if [ -r "/proc/$$/stat" ]; then
  k_start=$(awk '{ sub(/^.*[)] /, ""); print $20 }' "/proc/$$/stat") || exit 125
  k_decode=-d
else
  k_stamp=$(LC_ALL=C TZ=UTC0 ps -o lstart= -p "$$" | sed 's/ *$//') || exit 125
  k_start=$(LC_ALL=C date -ju -f '%a %b %e %T %Y' "$k_stamp" '+%s') || exit 125
  k_decode=-D
fi
case "$k_start" in ''|*[!0-9]*) exit 125 ;; esac

# Subshells inherit $$ and stay in this group. Its id cannot be recycled while
# a sender still belongs to it, even if the leader and CLI have already exited.
hard() {
  kill -KILL "-$$"
  exit 125
}
lost() {
  trap '' HUP TERM PIPE
  kill -TERM "-$$"
  sleep 2
  hard
}

watchdog() {
  # A function redirection can preserve a saved FIFO writer until it returns.
  exec 4>&- 5<&- </dev/null
  trap '' TERM
  missed=0
  while sleep 1; do
    kill -0 "$$" 2>/dev/null || hard
    if [ -d "$k_run/pulse" ] && rmdir "$k_run/pulse" 2>/dev/null; then
      missed=0
    else
      missed=$((missed + 1))
    fi
    # Include sampling, the two-second grace and scheduling in the 15 s bound.
    [ "$missed" -lt 9 ] || lost
  done
  hard
}

# Fixed reads bound allocation before parsing and never consume part of the next
# frame. The sentinel preserves the trailing LF. A dropped NUL shortens the read.
read_bytes() {
  block=$(dd bs=1 count="$1" 2>/dev/null && printf .) || lost
  [ "\${#block}" -eq "$(($1 + 1))" ] || lost
  block=\${block%.}
}

payload() {
  [ "$closed" = 0 ] || hard
  digits=\${block#D}
  digits=\${digits%:}
  count=$((1$digits - 10000))
  [ "$count" -gt 0 ] && [ "$count" -le 4096 ] && [ "$((count % 4))" = 0 ] || hard
  read_bytes "$((count + 1))"
  case "$block" in *"$lf") body=\${block%"$lf"} ;; *) hard ;; esac
  case "$body" in *[!A-Za-z0-9+/=]*|*=[!=]*|*===*) hard ;; esac
  printf '%s' "$body" | base64 "$k_decode" >&4 || hard
}

frames() {
  export LC_ALL=C
  closed=0
  lf='
'
  while :; do
    read_bytes 6
    case "$block" in
      "H0000$lf") mkdir "$k_run/pulse" 2>/dev/null || [ -d "$k_run/pulse" ] || lost ;;
      "C0000$lf") [ "$closed" = 0 ] || hard; closed=1; exec 4>&- ;;
      "T0000$lf") kill -TERM "-$$" ;;
      "K0000$lf") hard ;;
      D[0-9][0-9][0-9][0-9]:) payload ;;
      *) hard ;;
    esac
  done
}

mkfifo "$k_run/input" || exit 125
exec 4<>"$k_run/input"
exec 5<"$k_run/input"
rm "$k_run/input" || exit 125
trap lost HUP PIPE TERM
watchdog &
printf '%s %s\\n' "$$" "$k_start" >&2 || exit 125
# The private folder is for the supervisor alone. The program gets the mask of the host back.
( umask "$k_mask"; PATH=$k_path; exec "$@" ) <&5 5<&- 4>&- &
k_child=$!
exec 5<&-

# TERM belongs to the CLI. The independent observers must still be able to
# deliver a later KILL even while the CLI has stopped draining its input.
trap '' TERM
exec 3<&0
frames <&3 3<&- &
exec 4>&- 3<&- 0<&-
wait "$k_child"
exit "$?"
`;
