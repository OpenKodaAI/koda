import type { HostTestStep } from '@koda/contracts/views/hosts';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { MockContext } from '../handlers/types';
import type { InputOf, OutputOf } from '../../procedures';
import { wait } from './link';
import type { MockHost } from './state';
import { checkKey, peerOf } from './way';

type Target = InputOf<'hosts.test'>['target'];
type Result = OutputOf<'hosts.test'>['value'];

/** `hosts.test`: the steps up to the one that fails. Nothing of the host changes. */
export async function testHost(ctx: MockContext, target: Target): Promise<Result> {
  const { hosts } = ctx.state;
  const own = 'id' in target ? hosts.get(target.id) : undefined;
  const from = 'draft' in target ? target.draft : (own as MockHost);
  const place = {
    ...(from.address ? { address: from.address } : {}),
    ...(from.sshConfigAlias ? { sshConfigAlias: from.sshConfigAlias } : {}),
  };
  const peer = peerOf(place);
  const steps: Result['steps'] = [];
  await wait(ctx);
  const step = (id: HostTestStep['id'], ms: number, errorCode?: KodaErrorCode) => {
    steps.push({ id, ok: !errorCode, ms, ...(errorCode ? { errorCode } : {}) });
    return !errorCode;
  };
  const jumpId = from.jumpHostId;
  if (!step('resolve', 3)) return { steps };
  if (jumpId) {
    const up = hosts.rows.get(jumpId)?.link.state === 'online';
    if (!step('jump', 41, up ? undefined : 'host.unreachable')) return { steps };
  } else if (own?.proxyCommand) {
    const code = own.proxyCommand.confirmed ? undefined : 'host.proxy_command_unconfirmed';
    if (!step('proxy', 12, code)) return { steps };
  } else if (!step('tcp', 28, peer.failure?.at === 'tcp' ? peer.failure.code : undefined))
    return { steps };
  const { key } = peer;
  if (own) own.link.shownKey = key;
  const { verdict: said } = checkKey(own ?? place);
  const known = said === 'match' || said === 'unknown' ? said : 'mismatch';
  const hostKey = { ...key, known } as const;
  const verdict = {
    match: undefined,
    unknown: 'host.untrusted_key',
    mismatch: 'host.key_mismatch',
  } as const;
  if (!step('hostkey', 19, verdict[known])) return { steps, hostKey };
  if (!step('auth', 74, peer.asksCode ? 'host.auth_interactive_required' : peer.failure?.code))
    return { steps, hostKey };
  step('platform', 22);
  step('shell', 35);
  step('probe', 310);
  return { steps, hostKey };
}
