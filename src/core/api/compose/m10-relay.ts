import { randomBytes } from 'node:crypto';
import { SETTINGS_REGISTRY, type SettingKey } from '@koda/contracts/settings';
import { secureSocket } from '../../provider-net';
import {
  createRelayClient,
  webhookBase,
  type ConnectTls,
  type RelayFront,
  type RelayWebhooks,
} from '../../remote';
import type { RelayedRoutes } from '../../work/listener';
import { late } from './late';
import type { Kernel } from './types';

/** The Core at its relay (L24 §5.8), and the webhooks that come that way (§5.8.1). */

const WATCHED: ReadonlySet<unknown> = new Set<SettingKey>([
  'automations.relayWebhooks',
  'remote.enabled',
  'remote.reach',
  'remote.relay.url',
]);

export function buildRelay(
  k: Kernel,
  /** The room of this Core, once the vault was open. */
  room: () => string | undefined,
  connect: ConnectTls | undefined,
) {
  const routes = late<RelayedRoutes>('webhook routes');
  function setting(key: SettingKey): unknown {
    const { schema, default: spec } = SETTINGS_REGISTRY[key];
    const stored = schema.safeParse(k.settings.get(key));
    return stored.success ? stored.data : 'value' in spec ? spec.value : undefined;
  }

  /**
   * It follows from what the user chose and not from whether the relay is there now. Otherwise every
   * break of the connection would move the webhooks at the vendors.
   */
  function base(): string | null {
    const url = setting('remote.relay.url');
    const id = room();
    const wanted =
      setting('automations.relayWebhooks') === true &&
      setting('remote.enabled') === true &&
      setting('remote.reach') === 'relay';
    return wanted && typeof url === 'string' && id !== undefined ? webhookBase(url, id) : null;
  }

  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const offs = [
    k.bus.on('settings.changed', (change) => {
      if (WATCHED.has((change as { key?: unknown }).key)) tell();
    }),
  ];
  const webhooks: RelayWebhooks = {
    paths: () => (base() !== null && routes.isSet() ? routes.get().paths() : undefined),
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    receive: (request) => routes.get().receive(request),
  };
  const front: RelayFront = createRelayClient({
    clock: k.clock,
    logger: k.logger.child({ module: 'relay' }),
    jitter: () => randomBytes(4).readUInt32BE() / 2 ** 32,
    // The user typed the address, and the certificate has to be one that this computer trusts.
    connect:
      connect ??
      (({ host, port }, signal) =>
        secureSocket(
          k.ports.network?.proxy ?? {},
          { host, address: host, port },
          undefined,
          signal,
        )),
    webhooks,
  });

  return {
    front,
    base,
    take(next: RelayedRoutes): void {
      routes.set(next);
      offs.push(next.onAnnounced(tell));
    },
    stop(): void {
      for (const off of offs.splice(0)) off();
    },
  };
}
