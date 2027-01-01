import { createORPCClient, type ClientLink } from '@orpc/client';
import type { KodaClient } from '@koda/contracts/rpc';
import { GuardedLink } from './guarded-link';
import {
  Emitter,
  realTimers,
  type LinkEvent,
  type Timers,
  type Transport,
  type TransportKind,
} from './types';

type Link = ClientLink<Record<never, never>>;

/** An oRPC link that calls an in-process client (the mock Core, a fake). */
export function clientLink(client: KodaClient): Link {
  return {
    call: (path, input, options) => {
      let node: unknown = client;
      for (const segment of path) node = (node as Record<string, unknown> | undefined)?.[segment];
      if (typeof node !== 'function') {
        return Promise.reject(new TypeError(`no client function for ${path.join('.')}`));
      }
      const fn = node as (input: unknown, options: { signal?: AbortSignal }) => Promise<unknown>;
      return fn(input, options.signal ? { signal: options.signal } : {});
    },
  };
}

export interface LoopbackTransport extends Transport {
  /** A new link opens to `client` (a "port" arrives), with an optional desktop `coreEpoch`. */
  open(client: KodaClient, coreEpoch?: number): void;
  /** The link closes: pending calls reject `core.unavailable`, new ones wait. */
  close(): void;
}

/**
 * A transport over an in-process client whose link the caller opens and closes by hand: the
 * `ipc` transport's behaviour (GuardedLink, close-then-reject order) without a `MessagePort`.
 * Tests drive port drops and Core restarts with it.
 */
export function createLoopbackTransport(
  options: { kind?: TransportKind; timers?: Timers } = {},
): LoopbackTransport {
  const link = new GuardedLink(options.timers ?? realTimers);
  const events = new Emitter<LinkEvent>();
  const client = createORPCClient(link) as KodaClient;
  const close = (): void => {
    if (!link.isOpen()) return;
    events.emit({ type: 'close' });
    link.detach();
  };
  return {
    kind: options.kind ?? 'ipc',
    client,
    onLink: (listener) => events.on(listener),
    isOpen: () => link.isOpen(),
    reconnect: () => undefined,
    dispose: () => link.detach(),
    open: (target, coreEpoch) => {
      close();
      link.attach(clientLink(target));
      events.emit(coreEpoch === undefined ? { type: 'open' } : { type: 'open', coreEpoch });
    },
    close,
  };
}
