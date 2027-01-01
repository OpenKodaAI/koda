import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `systemctl` and `loginctl` of a host in small (L28 §5.5). They note what they are asked in
 * `asked`, and a file in the home folder makes one of them fail. Nothing reaches the manager of
 * the computer that runs the test.
 */
const PROGRAMS = {
  systemctl: `#!/bin/sh
echo "systemctl $*" >> "$HOME/asked"
[ ! -e "$HOME/no-bus" ] || exit 1
case $* in *enable*) [ ! -e "$HOME/no-enable" ] || exit 1 ;; esac
exit 0
`,
  loginctl: `#!/bin/sh
echo "loginctl $*" >> "$HOME/asked"
case $1 in
  show-user) if [ -e "$HOME/lingers" ]; then echo Linger=yes; else echo Linger=no; fi ;;
  enable-linger) [ ! -e "$HOME/no-linger" ] || exit 1; : > "$HOME/lingers" ;;
  disable-linger) rm -f "$HOME/lingers" ;;
esac
`,
};

/** Puts them into a folder of the search path. Gives what they were asked, in order. */
export function bootManager(folder: string, home: string): () => string[] {
  for (const [name, text] of Object.entries(PROGRAMS))
    writeFileSync(join(folder, name), text, { mode: 0o755 });
  const asked = join(home, 'asked');
  return () => (existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n') : []);
}
