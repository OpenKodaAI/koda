import { createHash } from 'node:crypto';
import { ROOM_SCOPES } from '@koda/contracts/link/hostlink-devices';
import type { z } from 'zod';
import type { RoomDeviceSchema } from '@koda/contracts/link/hostlink-devices';
import { BadAnswer } from '../../link';
import { canonicalJson } from '../../kernel';
import type { CoreSession } from '../link/ports';
import type { RoomScope, RoomsDeps } from './ports';
import type { ToldRooms } from './told';

/**
 * The list of devices of a host (L24b §5.18.1). It is always sent whole, and what the host took is
 * remembered as a digest. As long as the two differ, something is owed.
 */

const DAY = 86_400_000;
/** A device lives this long when the lease of the installs has no end. */
export const ROOM_DAYS = 30;
const MOST = 50;
/** A list that no longer changes anything is a fault of one of the two sides. */
const TRIES = 4;

const isRoomScope = (scope: string): scope is RoomScope =>
  (ROOM_SCOPES as readonly string[]).includes(scope);
const text = (key: Uint8Array) => Buffer.from(key).toString('base64url');

export function createRoomLists(deps: RoomsDeps, told: ToldRooms) {
  const { clock, rows } = deps;

  const isOn = (hostId: string) => {
    const row = rows.find(hostId);
    return row?.autonomy === 'on' && row.autonomy_device_path && deps.relayUrl() !== null;
  };
  /** The lease of the installs, seen from now (§5.33.8). */
  const leaseDays = (hostId: string) => rows.find(hostId)?.autonomy_max_offline_days ?? ROOM_DAYS;

  function wanted(hostId: string) {
    const relayUrl = isOn(hostId) ? deps.relayUrl() : null;
    const devices =
      relayUrl === null ? [] : deps.remote().devices.ofHost(hostId, relayUrl).slice(0, MOST);
    const until = clock.now() + leaseDays(hostId) * DAY;
    const list = devices.flatMap((device): z.input<typeof RoomDeviceSchema>[] => {
      const [first, ...more] = device.scopes.filter(isRoomScope);
      if (!first) return [];
      return [
        {
          deviceId: device.deviceId as `dev_${string}`,
          publicKey: text(device.publicKey),
          ...{ name: device.name, scopes: [first, ...more] },
          expiresAt: Math.min(device.expiresAt, until),
        },
      ];
    });
    // The lease moves with the clock. What the person chose does not.
    const known = canonicalJson({
      ...{ relayUrl, days: leaseDays(hostId) },
      devices: list.map((one, at) => ({ ...one, expiresAt: devices[at]?.expiresAt ?? 0 })),
    });
    const digest = createHash('sha256').update(known).digest('hex');
    return { digest, relayUrl, devices: list };
  }

  /** One call after the other, or an older list could overtake a newer one. */
  const queues = new Map<string, Promise<unknown>>();
  function oneByOne<T>(hostId: string, work: () => Promise<T>): Promise<T> {
    const result = (queues.get(hostId) ?? Promise.resolve()).catch(() => undefined).then(work);
    queues.set(hostId, result);
    return result;
  }

  async function once(session: CoreSession): Promise<'done' | 'again'> {
    const { hostId, call } = session;
    const before = told.get(hostId);
    const { digest, relayUrl, devices } = wanted(hostId);
    const { rev } = told.set(hostId, { rev: before.rev + 1, digest: '' });
    const answer = await call.hostlink.deviceRoom.set({
      ...{ enabled: relayUrl !== null, rev, relayUrl, devices },
    });
    const { roomId, publicKey, attached } = answer;
    if (answer.rev > rev) {
      // This computer went back in time, so it may name a device that was revoked since.
      deps.remote().devices.revokeOfHost(hostId, 'system');
      told.set(hostId, { rev: answer.rev });
      return 'again';
    }
    if (answer.rev < rev) throw new BadAnswer('hostlink.deviceRoom.set');
    const moved = before.publicKey !== null && publicKey !== before.publicKey;
    told.set(hostId, {
      ...{ digest, at: clock.now(), roomId },
      // A room that is closed for a moment keeps its name here, so other keys are noticed later.
      publicKey: relayUrl === null ? null : (publicKey ?? before.publicKey),
    });
    if (joined.get(session) !== attached) {
      joined.set(session, attached);
      deps.db.write((tx) =>
        deps.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]),
      );
    }
    if (!moved || publicKey === null || devices.length === 0) return 'done';
    // Every device is bound to the key of before, and none of them can come back.
    deps.remote().devices.revokeOfHost(hostId, 'system');
    return 'again';
  }

  /** What each link said about the relay. It is forgotten with the link. */
  const joined = new WeakMap<CoreSession, boolean>();

  return {
    isOn,
    leaseDays,
    attached(hostId: string): boolean {
      const session = deps.cores.current(hostId);
      return session !== undefined && joined.get(session) === true;
    },
    owed(hostId: string): boolean {
      const { rev, digest } = told.get(hostId);
      // A host that never had a room does not hear that it has none.
      if (rev === 0 && !isOn(hostId)) return false;
      return digest !== wanted(hostId).digest;
    },
    send: (session: CoreSession): Promise<void> =>
      oneByOne(session.hostId, async () => {
        for (let left = TRIES; left > 0; left -= 1) if ((await once(session)) === 'done') return;
      }),
  };
}
export type RoomLists = ReturnType<typeof createRoomLists>;
