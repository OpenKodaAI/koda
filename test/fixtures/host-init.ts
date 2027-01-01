import { setTimeout as sleep } from 'node:timers/promises';
import { buildImage, privileged, startSshContainer, type SshContainer } from '../ssh-container';
import { place } from './host-bundle';

/**
 * A container whose services start with it. On the machine of CI that is systemd itself. Elsewhere
 * a container has no extra rights and so no systemd (R4488): two small programs answer Koda as
 * `systemctl --user` and `loginctl` do, and `boot` starts what they enabled.
 */

const SYSTEMCTL = `#!/bin/sh
[ "$1" = --user ] || exit 1
units=$HOME/.config/systemd/user; wants=$units/default.target.wants
case $2 in
  show-environment | daemon-reload) ;;
  enable) [ -f "$units/$3" ] && mkdir -p "$wants" && ln -sf "$units/$3" "$wants/$3" ;;
  disable) rm -f "$wants/$3" ;;
  *) exit 1 ;;
esac
`;
const LOGINCTL = `#!/bin/sh
all=/var/lib/koda-linger
case $1 in
  show-user) if [ -e "$all/$2" ]; then echo Linger=yes; else echo Linger=no; fi ;;
  enable-linger) : > "$all/\${2-$(id -un)}" ;;
  disable-linger) rm -f "$all/\${2-$(id -un)}" ;;
  *) exit 1 ;;
esac
`;
/** Starts what each user with lingering enabled, with the few variables that a manager gives. */
const BOOT = `
for user in $(ls /var/lib/koda-linger); do
  for unit in /home/$user/.config/systemd/user/default.target.wants/*.service; do
    [ -f "$unit" ] || continue
    line=$(sed -n 's/^ExecStart=//p' "$unit")
    setsid setpriv --reuid="$user" --regid="$user" --init-groups env -i HOME="/home/$user" \\
      USER="$user" PATH=/usr/bin:/bin sh -c "exec $line" > /dev/null 2>&1 < /dev/null &
  done
done
`;

export interface HostWithInit {
  container: SshContainer;
  /** The computer restarts, and what its users enabled starts with it. */
  reboot(): Promise<void>;
}

export async function startHostWithInit(): Promise<HostWithInit> {
  const container = await startSshContainer(
    privileged
      ? { image: await buildImage('systemd'), init: true }
      : { image: await buildImage('host') },
  );
  const booted = async () => {
    if (!privileged) {
      await container.run(['sh', '-c', BOOT]);
      return;
    }
    for (let i = 0; i < 300; i += 1) {
      const { out } = await container.exec(['systemctl', 'is-system-running']);
      if (/running|degraded/.test(out)) return;
      await sleep(200);
    }
    throw new Error('systemd did not start');
  };
  if (!privileged) {
    await container.run(['install', '-d', '-m', '1777', '/var/lib/koda-linger']);
    await place(container, '/usr/local/bin/systemctl', SYSTEMCTL, '755');
    await place(container, '/usr/local/bin/loginctl', LOGINCTL, '755');
  }
  await booted();
  await container.run(['loginctl', 'enable-linger', 'dev']);
  return {
    container,
    async reboot() {
      await container.restart();
      await booted();
    },
  };
}
