import type { HostLink } from '../ports';
import type { Carrier } from './carrier';
import type { ChannelPool } from './pool';

/** What the rest of the Core gets of a host: its connections, seen as one link. */
export function createHostLink(deps: {
  hostId: string;
  namespace: string;
  platform: 'posix' | 'windows';
  first: Carrier;
  pool: ChannelPool<Carrier>;
}): HostLink {
  const { first, pool } = deps;
  return {
    hostId: deps.hostId,
    namespace: deps.namespace,
    platform: deps.platform,
    server: first.server,
    lost: first.closed,
    exec: (command, options) =>
      pool.open(
        options.class,
        (carrier, ended) => carrier.start(command, options, ended),
        options.signal,
        options.passing,
      ),
    sftp: (signal) => pool.open('long', (carrier, ended) => carrier.sftp(ended), signal),
    dial: first.dial,
    listen: first.listen,
  };
}
