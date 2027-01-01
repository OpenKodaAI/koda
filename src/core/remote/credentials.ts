import { createHash } from 'node:crypto';
import { DeviceIdSchema, type WebauthnRegistration } from '@koda/contracts/entities/remote';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type ChangeFeed, type Db, type EventPublisher, type WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';
import { createCredentialRows } from './credential-rows';
import type { Devices } from './devices';
import type { Pairing, ProvenPeer } from './pairing';
import type { DeviceParticipant } from './ports';
import { readRegistration, sameBytes } from './webauthn';

/**
 * Who may give a device its biometric credential, and when (L24 §5.9, R53): the phone while the
 * person pairs it, or in five minutes that the desktop opened. A device never replaces its own.
 */

export const WINDOW_MS = 5 * 60_000;
const LABEL = 'koda-remote-webauthn';

/**
 * What the authenticator signs to register. Both ends of the channel know the hash of its handshake
 * and nobody else does, so an answer made for another connection is no answer here (R4751).
 */
export const registrationChallenge = (handshakeHash: Uint8Array): string =>
  createHash('sha256').update(LABEL).update(handshakeHash).digest('base64url');

export interface CredentialsDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
}

export function createCredentials(deps: CredentialsDeps) {
  const { db, clock } = deps;
  const rows = createCredentialRows(db);

  function changed(tx: WriteTx, id: string): void {
    deps.feed.append(tx, [{ topic: 'devices', entityId: id, op: 'upsert' }]);
  }
  function registered(tx: WriteTx, id: string, via: 'pairing' | 'desktop', by: Principal): void {
    const payload = { deviceId: DeviceIdSchema.parse(id), via };
    const entity = { entityKind: 'device', entityId: id };
    publishEvent(deps, tx, 'remote.webauthn_registered', by, payload, entity);
    changed(tx, id);
  }

  const participant: DeviceParticipant = {
    paired(tx, pairingId, deviceId) {
      const waiting = rows.waiting(pairingId);
      if (!waiting) return;
      rows.save(tx, deviceId, waiting);
      rows.keep(tx, pairingId, null);
      registered(tx, deviceId, 'pairing', 'pairing');
    },
    revoked: (tx, deviceId) => rows.clear(tx, deviceId),
  };

  return {
    participant,
    get: rows.get,
    counted: (tx: WriteTx, deviceId: string, signCount: number) =>
      rows.count(tx, deviceId, signCount),

    onPairing(
      pairingId: string,
      input: WebauthnRegistration,
      peer: ProvenPeer,
      pairing: Pick<Pairing, 'claimedPlace'>,
    ): void {
      const { origin } = pairing.claimedPlace(pairingId, peer);
      const challenge = registrationChallenge(peer.handshakeHash);
      const credential = readRegistration(input, { origin, challenge });
      const waiting = rows.waiting(pairingId);
      // The answer of the first call was lost, and the phone asks again.
      if (waiting && sameBytes(waiting.id, credential.id)) return;
      if (waiting) throw new KodaError('remote.webauthn_exists');
      db.write((tx) => rows.keep(tx, pairingId, credential));
    },

    /** Opens five minutes for one registration. */
    allow(id: string, devices: Pick<Devices, 'get'>): void {
      const device = devices.get(id);
      if (!device) throw new KodaError('remote.device_not_found');
      if (device.state === 'revoked') throw new KodaError('remote.device_revoked');
      if (device.webauthnRegistered) throw new KodaError('remote.webauthn_exists');
      db.write((tx) => {
        rows.setWindow(tx, id, clock.now() + WINDOW_MS);
        changed(tx, id);
      });
    },
    onDevice(
      id: string,
      input: WebauthnRegistration,
      peer: ProvenPeer,
      devices: Pick<Devices, 'get'>,
    ): void {
      const device = devices.get(id);
      if (!device) throw new KodaError('remote.device_not_found');
      if (device.webauthnRegistered) throw new KodaError('remote.webauthn_exists');
      if (rows.windowUntil(id) <= clock.now()) throw new KodaError('remote.webauthn_not_allowed');
      // One call for each window, whatever it brings.
      db.write((tx) => rows.setWindow(tx, id, null));
      const credential = readRegistration(input, {
        origin: device.origin,
        challenge: registrationChallenge(peer.handshakeHash),
      });
      db.write((tx) => {
        rows.save(tx, id, credential);
        registered(tx, id, 'desktop', `device:${id}`);
      });
    },
    clear(id: string, devices: Pick<Devices, 'get'>, by: Principal): void {
      const device = devices.get(id);
      if (!device) throw new KodaError('remote.device_not_found');
      db.write((tx) => {
        rows.clear(tx, id);
        if (device.webauthnRegistered)
          publishEvent(
            deps,
            tx,
            'remote.webauthn_cleared',
            by,
            { deviceId: DeviceIdSchema.parse(id) },
            { entityKind: 'device', entityId: id },
          );
        changed(tx, id);
      });
    },
  };
}
export type Credentials = ReturnType<typeof createCredentials>;
