import { timingSafeEqual } from 'node:crypto';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { standsAt } from './addresses';
import type { createDeviceRows } from './device-rows';
import type { DevicesDeps } from './devices';

/** Devices of the room of a host (L24b §5.18.1): what the desktop says of them, and what the host keeps. */

/** One entry of the list that the desktop sends to its host. */
export interface RoomDevice {
  deviceId: string;
  publicKey: Uint8Array;
  name: string;
  scopes: readonly DeviceScope[];
  expiresAt: number;
}

export function createDeviceRooms(
  { db, clock, close }: DevicesDeps,
  at: {
    rows: ReturnType<typeof createDeviceRows>;
    ended(ids: readonly string[], reason: 'revoked' | 'expired'): void;
    revoking(tx: WriteTx, id: string, by: Principal): void;
    changed(tx: WriteTx, id: string): void;
  },
) {
  const { rows } = at;
  return {
    /** At the desktop: the devices that may answer this host now, over the relay of now (§5.2). */
    ofHost: (hostId: string, relayUrl: string): RoomDevice[] =>
      rows
        .ofHost(hostId)
        .filter(({ origin }) => standsAt(new URL(relayUrl).origin, origin))
        .filter(({ state, expiresAt }) => state === 'active' && expiresAt > clock.now())
        .flatMap(({ id, name, scopes, expiresAt }) => {
          const publicKey = rows.keyOf.get(id);
          return publicKey ? [{ deviceId: id, publicKey, name, scopes, expiresAt }] : [];
        }),
    /** At the desktop: the room is gone or has other keys, so none of them can come back. */
    revokeOfHost(hostId: string, by: Principal): void {
      const ids = rows.ofHost(hostId).flatMap(({ id, state }) => (state === 'revoked' ? [] : [id]));
      if (ids.length === 0) return;
      db.write((tx) => ids.forEach((id) => at.revoking(tx, id, by)));
      at.ended(ids, 'revoked');
    },
    /**
     * At the host: exactly these are its devices. One that is missing is closed and forgotten, and
     * so is one that comes with another key.
     */
    replaceAll(tx: WriteTx, list: readonly RoomDevice[], origin: string, by: Principal): void {
      const wanted = new Map(list.map((one) => [one.deviceId, one]));
      const sameKey = (id: string, key: Uint8Array) => {
        const stored = rows.keyOf.get(id);
        return stored?.length === key.length && timingSafeEqual(stored, key);
      };
      const gone: string[] = [];
      const over: string[] = [];
      const fewer: string[] = [];
      for (const old of rows.all()) {
        const next = wanted.get(old.id);
        if (next && sameKey(old.id, next.publicKey)) {
          const state = next.expiresAt > clock.now() ? 'active' : 'expired';
          const { name, scopes, expiresAt } = next;
          rows.save(tx, { ...old, name, scopes, state, expiresAt });
          if (state === 'expired') over.push(old.id);
          // A stream that the lost scope opened would run on.
          else if (old.scopes.some((one) => !scopes.includes(one))) fewer.push(old.id);
        } else {
          at.revoking(tx, old.id, by);
          rows.remove(tx, old.id);
          gone.push(old.id);
        }
      }
      const kept = new Set(rows.all().map(({ id }) => id));
      for (const { deviceId: id, publicKey, name, scopes, expiresAt } of list)
        if (!kept.has(id)) {
          const now = clock.now();
          const row = { ...{ id, name, publicKey, origin, scopes }, pairedAt: now, expiresAt };
          rows.insert(tx, { ...row, platform: 'other', hostId: null });
          at.changed(tx, id);
        }
      tx.afterCommit(() => {
        at.ended(gone, 'revoked');
        at.ended(over, 'expired');
        for (const id of fewer) close(id, 'scopes');
      });
    },
  };
}
