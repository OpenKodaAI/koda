import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import { createHostRoom, type HostRoom } from '../../host-side/room';
import type { HostVault } from '../../host-side/vault';
import { createHostRooms, type HostRooms } from '../../hosts';
import { KodaError } from '../../kernel';
import type { RemoteAccess } from './m10-remote';
import type { AloneArea } from './m10-autonomy';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/** The room of a host at the relay (L24b §5.18.1): the half of the desktop, and the one of the host. */

const RELAY = 'remote.relay.url';

export function desktopRooms(
  k: Kernel,
  deps: { links: Pick<HostLinks, 'rows' | 'cores'>; remote(): RemoteAccess },
): HostRooms {
  const { rows, cores } = deps.links;
  const rooms = createHostRooms({
    ...{ db: k.db, meta: k.meta, clock: k.clock, feed: k.feed, rows, cores },
    logger: k.logger.child({ module: 'host-rooms' }),
    relayUrl() {
      const stored = SETTINGS_REGISTRY[RELAY].schema.safeParse(k.settings.get(RELAY));
      return stored.success ? (stored.data ?? null) : null;
    },
    remote: () => deps.remote().remote,
  });
  const TOPICS = new Set(['devices', 'settings', 'hosts']);
  let seen = k.feed.head();
  const off = k.bus.on('feed.appended', ({ head }) => {
    const read = k.feed.read(seen);
    seen = head;
    if (read.type === 'resync' || read.items.some(({ topic }) => TOPICS.has(topic)))
      rooms.changed();
  });
  if (!k.config.safeMode) rooms.start();
  k.bus.on('core.stopping', () => {
    off();
    rooms.stop();
  });
  return rooms;
}

export function hostRoom(
  k: Kernel,
  { vault, remote }: { vault: HostVault; remote(): RemoteAccess },
): HostRoom {
  const { hostNamespace } = k.config;
  if (hostNamespace === undefined) throw new KodaError('core.internal', { detail: 'not a host' });
  return createHostRoom({
    ...{ db: k.db, meta: k.meta, clock: k.clock, vault, desktop: `host:${hostNamespace}` },
    logger: k.logger.child({ module: 'host-room' }),
    remote: () => remote().remote,
  });
}

/** What the desktop calls, with the room beside it: it shares the vault and ends with it. */
export function withRoom(
  services: Omit<AloneArea['services'], 'deviceRoom'>,
  room: HostRoom,
): AloneArea['services'] {
  const { autonomy } = services;
  return {
    ...services,
    deviceRoom: room.services,
    autonomy: {
      ...autonomy,
      async set(input, caller) {
        const answer = await autonomy?.set?.(input, caller);
        if (!answer) throw new KodaError('host.unsupported_operation');
        if (!input.enabled) await room.vaultChanged(true);
        else if (answer.vaultKey === 'created') await room.vaultChanged(false);
        return answer;
      },
    },
  };
}
