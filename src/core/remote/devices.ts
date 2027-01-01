import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import { DeviceIdSchema } from '@koda/contracts/entities/remote';
import { publishEvent, type ChangeFeed, type Db, type EventPublisher, type WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';
import { endAfter, shownEnd } from './lifetime';
import { createDeviceRooms } from './device-rooms';
import { createDeviceRows } from './device-rows';
import type { DeviceParticipant, DeviceRecord, DeviceRegistry } from './ports';

/** The paired devices: who they are and what each may do (L24 §4.3, §5.6). */

const SEEN_EVERY_MS = 60_000;

export interface DevicesDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  /** Closes every connection of the device before it returns. */
  close(deviceId: string, why: 'revoked' | 'expired' | 'scopes'): void;
  participants: readonly DeviceParticipant[];
}
export interface DeviceChange {
  id: string;
  name?: string | undefined;
  scopes?: readonly DeviceScope[] | undefined;
  notifications?: boolean | undefined;
  confirmOnDevice?: boolean | undefined;
}

export function createDevices(deps: DevicesDeps) {
  const { db, feed, clock, participants } = deps;
  const rows = createDeviceRows(db);
  const entity = (id: string) => ({ entityKind: 'device', entityId: id });
  const eventId = (id: string) => DeviceIdSchema.parse(id);
  const changed = (tx: WriteTx, id: string) =>
    feed.append(tx, [{ topic: 'devices', entityId: id, op: 'upsert' }]);

  function find(id: string): DeviceRecord {
    const device = rows.get(id);
    if (!device) throw new KodaError('remote.device_not_found');
    return device;
  }
  function ended(ids: readonly string[], reason: 'revoked' | 'expired'): void {
    for (const id of ids) {
      deps.close(id, reason);
      for (const participant of participants) participant.ended?.(id, reason);
    }
  }
  function revoking(tx: WriteTx, id: string, by: Principal): void {
    rows.revoke(tx, id, clock.now());
    for (const participant of participants) participant.revoked?.(tx, id);
    const reason = by === `device:${id}` ? 'self' : 'user';
    publishEvent(
      deps,
      tx,
      'remote.device_revoked',
      by,
      { deviceId: eventId(id), reason },
      entity(id),
    );
    changed(tx, id);
  }
  /** Devices whose time passed. Called where a state is read, so nothing waits for a timer. */
  function expireDue(): void {
    const due = rows.due.all(clock.now());
    if (due.length === 0) return;
    db.write((tx) => {
      for (const id of due) {
        rows.save(tx, { ...find(id), state: 'expired' });
        publishEvent(
          deps,
          tx,
          'remote.device_expired',
          'system',
          { deviceId: eventId(id) },
          entity(id),
        );
        changed(tx, id);
      }
    });
    ended(due, 'expired');
  }

  const registry: DeviceRegistry = {
    byKey(publicKey) {
      expireDue();
      return rows.byKey(publicKey);
    },
    get(id) {
      expireDue();
      return rows.get(id);
    },
    scopesOf(principal) {
      if (!principal.startsWith('device:')) return [];
      const device = rows.get(principal.slice('device:'.length));
      // A device of a host is nobody here (L24b §5.18.1).
      if (device?.hostId !== null || device.state !== 'active') return [];
      return device.expiresAt > clock.now() ? device.scopes : [];
    },
  };

  return {
    ...registry,
    ...createDeviceRooms(deps, { rows, ended, revoking, changed }),
    expireDue,
    list() {
      expireDue();
      return rows.all();
    },
    any: () => rows.all().length > 0,
    insert(tx: WriteTx, device: Parameters<typeof rows.insert>[1]): void {
      rows.insert(tx, device);
      changed(tx, device.id);
    },
    /** At most once a minute, whatever the device sends. */
    seen(id: string, source: string | null): void {
      const now = clock.now();
      const last = rows.get(id)?.lastSeenAt;
      if (last === undefined || (last !== null && now - last < SEEN_EVERY_MS)) return;
      db.write((tx) => {
        rows.seen(tx, id, now, source);
        changed(tx, id);
      });
    },
    update(change: DeviceChange): DeviceRecord {
      const old = find(change.id);
      if (change.confirmOnDevice && !old.webauthnRegistered)
        throw new KodaError('remote.webauthn_missing');
      const next: DeviceRecord = {
        ...old,
        name: change.name ?? old.name,
        scopes: change.scopes ?? old.scopes,
        notifications: change.notifications ?? old.notifications,
        confirmOnDevice: change.confirmOnDevice ?? old.confirmOnDevice,
      };
      db.write((tx) => {
        rows.save(tx, next);
        changed(tx, old.id);
        // A stream that the lost scope opened would run on, so the device connects again.
        if (old.scopes.some((scope) => !next.scopes.includes(scope)))
          tx.afterCommit(() => deps.close(old.id, 'scopes'));
      });
      return next;
    },
    renew(id: string, days: number | null, by: Principal): DeviceRecord {
      const old = find(id);
      if (old.state === 'revoked') throw new KodaError('remote.device_revoked');
      const next = { ...old, state: 'active' as const, expiresAt: endAfter(clock.now(), days) };
      db.write((tx) => {
        rows.save(tx, next);
        const payload = { deviceId: eventId(id), expiresAt: shownEnd(next.expiresAt) };
        publishEvent(deps, tx, 'remote.device_renewed', by, payload, entity(id));
        changed(tx, id);
      });
      return next;
    },
    /** The connections are closed when this returns. A second call changes nothing. */
    revoke(id: string, by: Principal): void {
      if (find(id).state === 'revoked') return;
      db.write((tx) => {
        revoking(tx, id, by);
        tx.afterCommit(() => ended([id], 'revoked'));
      });
    },
    revokeAll(): { revoked: number } {
      const ids = rows.all().flatMap(({ id, state }) => (state === 'revoked' ? [] : [id]));
      if (ids.length > 0) db.write((tx) => ids.forEach((id) => revoking(tx, id, 'local-desktop')));
      ended(ids, 'revoked');
      return { revoked: ids.length };
    },
  };
}
export type Devices = ReturnType<typeof createDevices>;
