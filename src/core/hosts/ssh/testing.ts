import { connect } from 'node:net';
import { once } from 'node:events';
import ssh2 from 'ssh2';
import { KodaError, realClock, type Clock } from '../../kernel';
import { makeSshKey, startFakeSsh, type FakeSshOptions } from '../../../../test/fake-ssh';
import type { HostLink } from '../ports';
import { UserAgent } from './agents';
import { carrierOf } from './built-in';
import { openConnection } from './connection';
import { createHostLink } from './link';
import { createChannelPool } from './pool';

/** A link with the pool of its connections, straight to a server and without the manager. */
export async function linkTo(
  to: { host: string; port: number; username: string; privateKey: string },
  options: {
    platform?: HostLink['platform'] | undefined;
    clock?: Clock;
    /** The host turns a second connection down. */
    alone?: boolean;
    /** The socket of an SSH agent, for the calls that forward it. */
    agent?: string;
  } = {},
) {
  const { platform = 'posix', clock = realClock, alone = false, agent } = options;
  const key = ssh2.utils.parseKey(to.privateKey);
  if (key instanceof Error) throw key;
  const abort = new AbortController();
  const { username } = to;
  const open = async () => {
    const socket = connect(to.port, to.host);
    await once(socket, 'connect');
    const connection = await openConnection(
      {
        transport: socket,
        username,
        knownKinds: [],
        check: () => undefined,
        credentials: () => Promise.resolve({ username, keys: [key] }),
        signal: abort.signal,
        ...(agent ? { agent: new UserAgent([agent]) } : {}),
      },
      clock,
    );
    return carrierOf(connection);
  };
  const first = await open();
  const more = alone ? () => Promise.reject(new KodaError('host.unreachable')) : open;
  const pool = createChannelPool({ first, clock, more, onUse: () => undefined });
  const link = createHostLink({
    hostId: 'hst_fake',
    namespace: '01J0000000000000000000HOST',
    platform,
    first,
    pool,
  });
  return { link, end: () => pool.end() };
}

/** A link to a fake host whose commands run in a real shell of this computer. */
export async function fakeLink(
  options: Partial<FakeSshOptions> & { platform?: HostLink['platform'] } = {},
) {
  const { platform, ...rest } = options;
  const { publicKey, privateKey } = makeSshKey();
  const host = await startFakeSsh({ users: { ada: { keys: [publicKey] } }, ...rest });
  const { link, end } = await linkTo(
    { host: host.host, port: host.port, username: 'ada', privateKey },
    { platform },
  );
  return {
    host,
    link,
    async close() {
      end();
      await host.close();
    },
  };
}
