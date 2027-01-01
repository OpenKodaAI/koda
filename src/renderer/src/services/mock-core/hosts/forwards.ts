import type { ForwardView } from '@koda/contracts/views/hosts';
import type { MockHandlers } from '../handlers/types';
import { fail, optionalKey, result, str } from '../kernel';
import { need } from './link';
import type { InputOf } from '../../procedures';

const LIMIT = 32;
const FIRST_LOCAL_PORT = 49_200;

/** `hosts.forwards.*` (L24b §5.9). No port is opened: the page of the mock has no network. */
export const forwardHandlers: MockHandlers = {
  'hosts.forwards.list': (input, { state }) =>
    [...state.hosts.forwards.values()].filter(
      (row) => input.hostId === undefined || row.hostId === input.hostId,
    ),
  'hosts.forwards.open': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.forwards.open', async () => {
      const {
        hostId,
        remotePort,
        remoteHost = '127.0.0.1',
      } = input as InputOf<'hosts.forwards.open'>;
      const { hosts } = ctx.state;
      await need(ctx, hosts.requireTarget(hostId));
      const own = [...hosts.forwards.values()].filter((row) => row.hostId === hostId);
      const same = own.find(
        (row) => row.remotePort === remotePort && row.remoteHost === remoteHost,
      );
      if (!same && own.filter((row) => row.state === 'open').length >= LIMIT)
        fail('host.forward_limit');
      const localPort = same?.localPort ?? FIRST_LOCAL_PORT + hosts.forwards.size;
      const row: ForwardView = {
        id: same?.id ?? ctx.kernel.newId('pfw'),
        hostId,
        remoteHost,
        remotePort,
        localPort,
        localUrl: `http://localhost:${localPort}/`,
        state: 'open',
        createdAt: same?.createdAt ?? ctx.kernel.iso(),
      };
      hosts.forwards.set(row.id, row);
      return result(row, hosts.changed(hostId));
    }),
  'hosts.forwards.close': (input, ctx) => {
    const { hosts } = ctx.state;
    const row = hosts.forwards.get(str(input, 'id'));
    if (!row) return result({ ok: true }, ctx.kernel.head);
    hosts.forwards.delete(row.id);
    return result({ ok: true }, hosts.changed(row.hostId));
  },
};
