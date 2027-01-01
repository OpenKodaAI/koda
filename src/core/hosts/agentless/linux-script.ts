import type { SandboxScript } from './launch-script';
import { STAND } from './stand-script';

/** The sandbox of a Linux host. It begins empty, and only what the command may use is put into it. */

/** Where the folder with the way out is inside the sandbox. No host has a folder of this name. */
const DOOR = '/.koda-net';
export const DOOR_PORT = 3128;
/** The name of its socket. The command sees no other place on the host with it. */
export const DOOR_NAME = 's';

const FENCE = `
hold() { printf '%s\\0' "$@"; }
# Whether a path is or passes a link that is put back. It is closed where it leads. A mount on its own
# name would fail while a command has the link away, and what lies there then is put aside (R5440).
led() {
  while IFS= read -r k_l; do
    case $1 in "$k_l" | "$k_l"/*) return 0 ;; esac
  done < "$k_box/led"
  return 1
}
${STAND}fence() {
  sed -n 's/^L //p' "$k_box/way" "$k_box/told" > "$k_box/led"
  {
    hold --unshare-all --die-with-parent --proc /proc --dev /dev
    [ -n "$k_pty" ] || hold --new-session
    sorted r | while IFS= read -r k_p; do [ ! -e "$k_p" ] || hold --ro-bind "$k_p" "$k_p"; done
    sorted w | while IFS= read -r k_p; do [ ! -e "$k_p" ] || hold --bind "$k_p" "$k_p"; done
    while IFS= read -r k_p; do hold --bind "$k_p" "$k_p"; done < "$k_box/pinned"
    while IFS= read -r k_p; do hold --ro-bind "$k_p" "$k_p"; done < "$k_box/held"
    # A denied path goes last, so nothing opens it again. The list holds where a link leads, too.
    sorted d | while IFS= read -r k_p; do
      if [ -h "$k_p" ] || led "$k_p"; then continue; fi
      # One that another command took away in this moment.
      ! grep -qxF -- "S $k_p" "$k_box/stands" || put "$k_p"
      if [ -d "$k_p" ]; then
        hold --tmpfs "$k_p"
        printf '%s\\n' "$k_p" >> "$k_box/closed"
      elif [ -e "$k_p" ]; then hold --ro-bind /dev/null "$k_p"
      fi
    done
    while IFS= read -r k_p; do hold --ro-bind /dev/null "$k_p"; done < "$k_box/shut"
    sorted k | while IFS= read -r k_p; do [ ! -d "$k_p" ] || hold --ro-bind "$k_p" "$k_p"; done
    while IFS= read -r k_p; do hold --remount-ro "$k_p"; done < "$k_box/closed"
    case $k_way in
      door) hold --ro-bind "$k_door" ${DOOR} ;;
      host)
        # The names of the network are often kept in a place outside the folders of the system.
        hold --share-net
        k_p=$(real /etc/resolv.conf)
        [ -z "$k_p" ] || hold --ro-bind "$k_p" "$k_p"
        ;;
    esac
    hold --remount-ro / --chdir "$k_cwd"
  } > "$k_box/args"
}
`;

/**
 * Runs the command where there is no network at all, and keeps what the system counted: a message
 * without a way out is the only sign that the command wanted one.
 */
const COUNTED =
  '"$@" 8>&-; k_code=$?; cat /proc/net/snmp /proc/net/snmp6 >&8 2> /dev/null; exit "$k_code"';

const BOXED = `
boxed() {
  case $k_way in
    door) PATH=$k_want "$k_tool" --args 9 -- "$k_bridge" ${DOOR_PORT} ${DOOR}/${DOOR_NAME} -- "$@" ;;
    host) PATH=$k_want "$k_tool" --args 9 -- "$@" ;;
    *) PATH=$k_want "$k_tool" --args 9 -- /bin/sh -c '${COUNTED}' koda "$@" 8> "$k_box/counts" ;;
  esac 9< "$k_box/args"
}
`;

export const BUBBLEWRAP: SandboxScript = {
  tool: 'bwrap',
  functions: `${FENCE}${BOXED}`,
  bare: '"$k_tool" --unshare-all --die-with-parent --ro-bind / / --proc /proc --dev /dev',
  missed: `if [ -f "$k_box/counts" ] && [ -n "$(awk '
  $1 == "Ip:" || $1 == "Udp:" {
    if ($2 ~ /^[A-Za-z]/) { for (i = 2; i <= NF; i++) name[i] = $i; next }
    for (i = 2; i <= NF; i++) if ($i > 0 && (name[i] == "OutNoRoutes" || name[i] == "NoPorts")) print
  }
  $1 == "Ip6OutNoRoutes" && $2 > 0' "$k_box/counts")" ]; then : > "$k_box/net"; fi
`,
};
