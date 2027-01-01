import type { HostAutonomyStatus } from '@koda/contracts/views/hosts';
import type { InputOf } from '../../procedures';
import type { MockHost } from './state';

/** The service that starts Koda with its host (L24b §5.33.5). The texts are shorter than the real ones. */

const HOME = '/home/koda';
const UNIT = 'koda-core-mock.service';

export function saveBoot(host: MockHost, input: InputOf<'hosts.setAutonomy'>): void {
  if (!input.enabled) host.boot = 'none';
  else if (input.bootService !== undefined)
    host.boot = !input.bootService
      ? 'none'
      : host.link.state === 'online'
        ? 'installed'
        : 'requested';
  if (host.boot === 'installed' && host.name.includes('login'))
    host.adminUndo = "sudo loginctl disable-linger 'koda'";
}

/** Known only of a host that answers, as in the Core. A host named `login` has no lingering. */
export function bootOf(host: MockHost): HostAutonomyStatus['boot'] {
  if (host.link.state !== 'online') return undefined;
  const there = host.boot === 'installed';
  const atLogin = host.name.includes('login');
  return {
    files: [
      {
        path: `${HOME}/.koda/n/mock/boot`,
        text: '#!/bin/sh\nexec core/mock/bin/koda-core serve\n',
      },
      {
        path: `${HOME}/.config/systemd/user/${UNIT}`,
        text: `[Service]\nExecStart=/bin/sh "${HOME}/.koda/n/mock/boot"\nRestart=on-failure\n`,
      },
    ],
    commands: ['systemctl --user daemon-reload', `systemctl --user enable ${UNIT}`],
    startsAt: there ? (atLogin ? 'login' : 'boot') : null,
    adminCommand: there && atLogin ? "sudo loginctl enable-linger 'koda'" : null,
    failedStep: host.boot === 'failed' ? 'no_manager' : null,
  };
}
