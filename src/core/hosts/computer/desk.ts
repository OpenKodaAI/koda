import type { Readable, Writable } from 'node:stream';
import { q } from '../install/shell';
import type { HostLink } from '../ports';
import { POSIX_COMMAND } from '../script';

/**
 * Looks for the session of the user of a host without a Core and starts `koda-desk` in it (L23
 * §5.11). It reads what the programs of this user were started with, like the Core of a host does
 * (`host-side/computer/display.ts`), and no program of anybody else.
 */
export const deskScript = (program: string, proc = '/proc') => `LC_ALL=C; export LC_ALL
k_display= k_authority= k_wayland=
for k_dir in ${q(proc)}/[0-9]*; do
  { [ -O "$k_dir" ] && [ -r "$k_dir/environ" ]; } || continue
  k_d= k_a= k_w= k_s=
  while IFS= read -r k_line; do
    case $k_line in
      SUDO_UID=*) k_s=1 ;;
      WAYLAND_DISPLAY=?* | XDG_SESSION_TYPE=wayland) k_w=1 ;;
      DISPLAY=:[0-9]*) case \${k_line#DISPLAY=:} in *[!0-9.]*) ;; *) k_d=\${k_line#DISPLAY=} ;; esac ;;
      XAUTHORITY=/*) k_a=\${k_line#XAUTHORITY=} ;;
    esac
  done <<KODA_ENVIRONMENT
$(tr '\\0' '\\n' < "$k_dir/environ" 2>/dev/null)
KODA_ENVIRONMENT
  [ -z "$k_s" ] || continue
  [ -z "$k_w" ] || k_wayland=1
  if [ -n "$k_d" ] && { [ -z "$k_display" ] || { [ -z "$k_authority" ] && [ -n "$k_a" ]; }; }; then
    k_display=$k_d k_authority=$k_a
  fi
done
if [ -n "$k_wayland" ] || [ -z "$k_display" ]; then
  echo '{"event":"no-display","protocol":1}'
  exit 69
fi
DISPLAY=$k_display; export DISPLAY
unset XAUTHORITY WAYLAND_DISPLAY
[ -z "$k_authority" ] || { XAUTHORITY=$k_authority; export XAUTHORITY; }
exec ${q(program)} stdio
`;

/** Its lines, until the channel or the connection ends. Then it lets go of every key. */
export async function openHostDesk(
  link: Pick<HostLink, 'exec'>,
  program: string,
  signal: AbortSignal,
): Promise<{ stdin: Writable; stdout: Readable; close(): void }> {
  const channel = await link.exec(POSIX_COMMAND, { class: 'long', signal });
  // What it says there can name a file of the host. Nobody reads it.
  channel.stderr.on('error', () => undefined).resume();
  channel.exited.catch(() => channel.stdout.destroy());
  channel.stdin.write(deskScript(program));
  return { stdin: channel.stdin, stdout: channel.stdout, close: () => channel.close() };
}
