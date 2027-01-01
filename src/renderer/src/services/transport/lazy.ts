import { createORPCClient } from '@orpc/client';
import type { KodaClient } from '@koda/contracts/rpc';
import { Emitter, type LinkEvent, type Transport, type TransportKind } from './types';

/**
 * A transport that exists at once while the real one loads (the mock Core is a dynamic import,
 * L30 §5.1 rule 1). Calls wait for the real transport; link events are forwarded once it exists.
 */
export function lazyTransport(kind: TransportKind, load: Promise<Transport>): Transport {
  const events = new Emitter<LinkEvent>();
  let inner: Transport | undefined;
  let disposed = false;
  const ready = load.then((transport) => {
    inner = transport;
    if (disposed) {
      transport.dispose();
      return transport;
    }
    transport.onLink((event) => events.emit(event));
    if (transport.isOpen()) events.emit({ type: 'open' });
    return transport;
  });
  ready.catch(() => events.emit({ type: 'refused', reason: 'unavailable' }));

  const client = createORPCClient({
    call: async (path, input, options) => {
      const transport = await ready;
      let node: unknown = transport.client;
      for (const segment of path) node = (node as Record<string, unknown>)[segment];
      return (node as (input: unknown, options: unknown) => Promise<unknown>)(input, options);
    },
  }) as KodaClient;

  return {
    kind,
    client,
    onLink: (listener) => events.on(listener),
    isOpen: () => inner?.isOpen() ?? false,
    reconnect: () => inner?.reconnect(),
    dispose: () => {
      disposed = true;
      inner?.dispose();
    },
  };
}
