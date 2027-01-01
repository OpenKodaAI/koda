import { createORPCClient } from '@orpc/client';
import type { KodaClient } from '@koda/contracts/rpc';
import type { NoiseChannel } from './noise-channel';
import { GuardedLink } from './guarded-link';

/** The API over one channel, for the pairing. Its calls end with the channel. */
export function clientOf(channel: NoiseChannel): KodaClient {
  const link = new GuardedLink();
  link.attach(channel.link);
  void channel.ended.then(() => link.detach());
  return createORPCClient(link) as KodaClient;
}
