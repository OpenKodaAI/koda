import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import type { KodaClient } from '@koda/contracts/rpc';
import { createPortServer, type Core } from '../../src/core/api';

/** A client over a real port, as the window has one. */
export function portClient(core: Core) {
  const { port1, port2 } = new MessageChannel();
  createPortServer(core).attach(port1, { principal: 'local-desktop', clientId: 'perf' });
  port2.start();
  const client: KodaClient = createORPCClient(new RPCLink({ port: port2 }));
  return { client, close: () => port2.close() };
}
