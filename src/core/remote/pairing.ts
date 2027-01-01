import { createHash, timingSafeEqual } from 'node:crypto';
import { sasOf } from '@koda/noise';
import { HostIdSchema } from '@koda/contracts/entities/automation-runs';
import { PairingIdSchema } from '@koda/contracts/entities/remote';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { DevicePlatform, PairingState } from '@koda/contracts/views/remote';
import { publishEvent, type Db, type EventPublisher } from '../db';
import {
  KodaError,
  type Waker,
  toIso,
  type CancelTimer,
  type Clock,
  type IdGenerator,
} from '../kernel';
import type { Devices } from './devices';
import { createRoomPairings } from './pairing-rooms';
import type { Limits } from './limits';
import { createPairingRows, type PairingRecord } from './pairing-rows';
import type { DeviceParticipant, DeviceRecord } from './ports';
import { RELAY_SOURCE } from './source';
import { isFinal, pairingStep, type PairingEvent } from './states';
import { endAfter } from './lifetime';

/** Pairing by a code (L24 §4.2, §5.4). The person compares the digits; nothing here does it. */

const DAY_MS = 86_400_000;
export const PAIRING_MS = 5 * 60_000;
const TOKEN_BYTES = 32;
export const hashOf = (token: string) => createHash('sha256').update(token).digest();
const hostOf = (id: string | null) => (id === null ? {} : { hostId: HostIdSchema.parse(id) });
const sameKey = (a: Uint8Array | null, b: Uint8Array) =>
  a !== null && a.length === b.length && timingSafeEqual(a, b);

/** What the handshake of a connection proved. */
export interface ProvenPeer {
  readonly key: Uint8Array;
  readonly handshakeHash: Uint8Array;
  readonly source: string | null;
}
/** What the code says besides the token. */
export interface PairingPlace {
  origin: string;
  coreKey: Uint8Array;
  fingerprint?: string | undefined;
  /** The code is for the room of this host (L24b §5.18.1). */
  hostId?: string;
}

export interface PairingDeps extends EventPublisher {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  random(size: number): Uint8Array;
  limits: Limits;
  devices: Pick<Devices, 'insert' | 'byKey' | 'get'>;
  participants: readonly DeviceParticipant[];
  lifetimeDays(): number | null;
  /** A pairing reached its last state, so the connection of the phone has nothing left to do. */
  finished(key: Uint8Array | null): void;
}

export function createPairing(deps: PairingDeps) {
  const { db, clock, limits } = deps;
  const rows = createPairingRows(db);
  const readers = new Set<Waker<'changed'>>();
  let timer: CancelTimer | undefined;
  /** The origin the live pairing was made for. It is the origin of the device. */
  let origin = '';

  const eventId = (id: string) => PairingIdSchema.parse(id);
  const tell = () => readers.forEach((reader) => reader.notify('changed'));
  function step(row: PairingRecord, event: PairingEvent): PairingState | undefined {
    const next = pairingStep(row.state, event);
    if ('refused' in next) throw new KodaError(next.refused);
    return 'to' in next ? next.to : undefined;
  }
  function get(id: string): PairingRecord {
    const row = rows.get(id);
    if (!row) throw new KodaError('remote.pairing_invalid');
    return row;
  }
  function settled(key: Uint8Array | null): void {
    timer?.();
    timer = undefined;
    tell();
    deps.finished(key);
  }
  /** Ends the live one: its time passed, another one starts, or the server stops. */
  function endLive(event: 'elapse' | 'replace'): void {
    const row = rows.live();
    if (!row) return;
    const to = step(row, { type: event });
    if (!to) return;
    db.write((tx) => rows.finish(tx, row.id, to, null));
    settled(row.key);
  }
  function expireDue(): void {
    const row = rows.live();
    if (row && row.expiresAt <= clock.now()) endLive('elapse');
  }
  function refuseClaim(code: 'remote.pairing_invalid' | 'remote.pairing_expired'): never {
    limits.claimFailed();
    throw new KodaError(limits.pairingLocked() ? 'remote.pairing_locked' : code);
  }

  /** From here on the code counts. */
  function begin(place: string, until: number): void {
    origin = place;
    timer?.();
    timer = clock.setTimer(Math.max(0, until - clock.now()), expireDue);
  }
  /** Of this Core. A code for the room of a host lets nobody in here. */
  const own = () => {
    expireDue();
    const row = rows.live();
    return row?.hostId === null ? row : undefined;
  };

  return {
    ...createRoomPairings(deps, { rows, get, step, settled, tell, expireDue, endLive, begin }),
    expireDue,
    stop: () => endLive('replace'),
    /** The Core ends, and its database with it. One for the room of a host has no server to end it. */
    halt(): void {
      timer?.();
      timer = undefined;
    },
    prune: () => db.write((tx) => rows.prune(tx, clock.now() - DAY_MS)),
    /** Does this key belong to the phone that waits for the answer? */
    claimedBy(key: Uint8Array): boolean {
      return sameKey(own()?.key ?? null, key);
    },
    open: (): boolean => own()?.state === 'open',

    start(
      input: { scopes: readonly DeviceScope[]; expiresInDays?: number | null | undefined },
      place: PairingPlace,
      by: Principal,
    ) {
      endLive('replace');
      limits.unlockPairing();
      const token = Buffer.from(deps.random(TOKEN_BYTES)).toString('base64url');
      const now = clock.now();
      const row = {
        id: deps.ids.next('pai'),
        tokenHash: hashOf(token),
        scopes: input.scopes,
        days: input.expiresInDays === undefined ? deps.lifetimeDays() : input.expiresInDays,
        ...{ now, hostId: place.hostId ?? null },
        expiresAt: now + PAIRING_MS,
      };
      db.write((tx) => {
        rows.insert(tx, row);
        const payload = {
          ...{ pairingId: eventId(row.id), scopes: [...row.scopes] },
          ...hostOf(row.hostId),
        };
        publishEvent(deps, tx, 'remote.pairing_started', by, payload);
      });
      begin(place.origin, row.expiresAt);
      const code = new URLSearchParams({
        v: '1',
        t: token,
        k: Buffer.from(place.coreKey).toString('base64url'),
        ...(place.fingerprint ? { f: place.fingerprint } : {}),
      });
      // The fragment stays in the browser: no server and no proxy sees it.
      const url = `${place.origin.replace(/\/$/, '')}/pair#${code.toString()}`;
      return { pairingId: row.id, qr: url, url, expiresAt: toIso(row.expiresAt) };
    },

    claim(input: { token: string; name: string; platform: DevicePlatform }, peer: ProvenPeer) {
      // At a relay every device has the same source, so one connection counts for itself.
      const claimant =
        peer.source === RELAY_SOURCE
          ? Buffer.from(peer.handshakeHash).toString('base64url')
          : peer.source;
      if (!limits.mayClaim(claimant)) throw new KodaError('remote.rate_limited');
      if (limits.pairingLocked()) throw new KodaError('remote.pairing_locked');
      expireDue();
      const row = rows.byTokenHash(hashOf(input.token));
      // A key that is a device already cannot become a second one.
      if (!row || row.hostId !== null || deps.devices.byKey(peer.key))
        return refuseClaim('remote.pairing_invalid');
      const next = pairingStep(row.state, { type: 'claim', sameKey: sameKey(row.key, peer.key) });
      if ('refused' in next) return refuseClaim(next.refused);
      const sas = row.sas ?? sasOf(peer.handshakeHash);
      if ('to' in next) {
        db.write((tx) => {
          rows.claim(tx, row.id, {
            key: peer.key,
            name: input.name,
            platform: input.platform,
            sas,
          });
          publishEvent(deps, tx, 'remote.pairing_claimed', 'pairing', {
            pairingId: eventId(row.id),
            source: peer.source,
          });
          tx.afterCommit(tell);
        });
      }
      return { pairingId: eventId(row.id), sas };
    },

    approve(
      input: { pairingId: string; scopes: readonly DeviceScope[]; expiresInDays: number | null },
      by: Principal,
    ): DeviceRecord {
      expireDue();
      const row = get(input.pairingId);
      const to = step(row, { type: 'approve' });
      const { key, name, platform } = row;
      if (!to || !key || !name || !platform) throw new KodaError('remote.pairing_invalid');
      const id = deps.ids.next('dev');
      const now = clock.now();
      db.write((tx) => {
        deps.devices.insert(tx, {
          id,
          name,
          platform,
          publicKey: key,
          origin,
          scopes: input.scopes,
          hostId: row.hostId,
          pairedAt: now,
          expiresAt: endAfter(now, input.expiresInDays),
        });
        rows.finish(tx, row.id, to, id);
        for (const participant of deps.participants) participant.paired?.(tx, row.id, id);
        publishEvent(
          deps,
          tx,
          'remote.device_paired',
          by,
          { deviceId: id, scopes: [...input.scopes], ...hostOf(row.hostId) },
          { entityKind: 'device', entityId: id },
        );
        tx.afterCommit(() => settled(key));
      });
      const device = deps.devices.get(id);
      if (!device) throw new KodaError('remote.device_not_found');
      return device;
    },

    reject(id: string): void {
      expireDue();
      const row = get(id);
      const to = step(row, { type: 'reject' });
      if (!to) return;
      db.write((tx) => {
        rows.finish(tx, id, to, null);
        tx.afterCommit(() => settled(row.key));
      });
    },

    /** Where the phone that claimed this pairing stands. Nobody else has a place in it. */
    claimedPlace(id: string, peer: ProvenPeer): { origin: string } {
      expireDue();
      const row = rows.get(id);
      if (row?.state !== 'claimed' || !sameKey(row.key, peer.key))
        throw new KodaError('remote.pairing_invalid');
      return { origin };
    },

    /** `peer` is undefined for the dialog on this computer. */
    watch(id: string, peer: ProvenPeer | undefined) {
      const read = () => {
        expireDue();
        const row = get(id);
        if (peer && !sameKey(row.key, peer.key)) throw new KodaError('remote.pairing_invalid');
        return row;
      };
      read();
      return {
        read,
        final: (row: PairingRecord) => isFinal(row.state),
        listen(reader: Waker<'changed'>) {
          readers.add(reader);
          return () => void readers.delete(reader);
        },
      };
    },
  };
}
export type Pairing = ReturnType<typeof createPairing>;
