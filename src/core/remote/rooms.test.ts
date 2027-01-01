import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { isKodaError } from '../kernel';
import type { RoomDevice } from './device-rooms';
import { deviceRig, peerOf, place, tokenOf } from './testing';
import { tokenHashOf } from './index';

/** A pairing and a list of devices that two Cores share (L24b §5.18.1). */

const HOST = 'hst_01JF0000000000000000000000';
const DEVICE = 'dev_01JF0000000000000000000000';
const DESKTOP = `host:${HOST}` as const;
const MINUTE = 60_000;
const phone = { name: 'Phone', platform: 'ios' } as const;

let desktop: MigratedTestDb;
let host: MigratedTestDb;
beforeEach(() => {
  desktop = migratedTestDb();
  host = migratedTestDb();
});
afterEach(() => {
  desktop.close();
  host.close();
});
function code(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (isKodaError(error)) return error.code;
    throw error;
  }
  return 'none';
}

/** The code is made at the desktop and counts at the host. */
function offered() {
  const here = deviceRig(desktop);
  const there = deviceRig(host);
  const { pairingId, url, expiresAt } = here.pairing.start(
    { scopes: ['read', 'approve'] },
    { ...place, hostId: HOST },
    'local-desktop',
  );
  const token = tokenOf(url);
  const offer = { id: pairingId, tokenHash: tokenHashOf(token), expiresAt: Date.parse(expiresAt) };
  there.pairing.offer(offer, place.origin, DESKTOP);
  const stateOf = (rig: typeof here) => rig.pairing.watch(pairingId, undefined).read().state;
  return { here, there, id: pairingId, token, offer, stateOf };
}
const listed = (seed: number, more: Partial<RoomDevice> = {}): RoomDevice => ({
  ...{ deviceId: DEVICE, publicKey: peerOf(seed).key, name: 'Phone' },
  ...{ scopes: ['read', 'approve'], expiresAt: host.clock.now() + 60 * MINUTE, ...more },
});

describe('a pairing with the room of a host', () => {
  it('counts at the host alone, once, and only its hash is there', () => {
    const { here, there, token, stateOf } = offered();
    expect(code(() => here.pairing.claim({ token, ...phone }, peerOf(1)))).toBe(
      'remote.pairing_invalid',
    );
    there.pairing.claim({ token, ...phone }, peerOf(1));
    expect(stateOf(there)).toBe('claimed');
    expect(code(() => there.pairing.claim({ token, ...phone }, peerOf(2)))).toBe(
      'remote.pairing_invalid',
    );
    expect(host.db.conn.serialize().includes(token)).toBe(false);
  });

  it('takes the same offer twice, and no other code under a name that is known', () => {
    const { there, offer, token } = offered();
    expect(code(() => there.pairing.offer(offer, place.origin, DESKTOP))).toBe('none');
    const other = { ...offer, tokenHash: tokenHashOf('another') };
    expect(code(() => there.pairing.offer(other, place.origin, DESKTOP))).toBe(
      'remote.pairing_invalid',
    );
    there.pairing.claim({ token, ...phone }, peerOf(1));
    expect(code(() => there.pairing.offer(offer, place.origin, DESKTOP))).toBe(
      'remote.pairing_invalid',
    );
  });

  it('ends after five minutes at the host, whatever the desktop said', () => {
    const { there, offer } = offered();
    const id = 'pai_01JF0000000000000000000001';
    const tokenHash = tokenHashOf('long');
    there.pairing.offer(
      { ...offer, id, tokenHash, expiresAt: offer.expiresAt + 900 * MINUTE },
      place.origin,
      DESKTOP,
    );
    host.clock.advance(5 * MINUTE);
    expect(code(() => there.pairing.claim({ token: 'long', ...phone }, peerOf(1)))).toBe(
      'remote.pairing_expired',
    );
  });

  it('is approved at the host only when the list with the device came first', () => {
    const { there, id, token, stateOf } = offered();
    there.pairing.claim({ token, ...phone }, peerOf(1));
    expect(code(() => there.pairing.finishHere(id, true))).toBe('remote.pairing_invalid');
    // Another phone under the name of this one does not help it.
    host.db.write((tx) => there.devices.replaceAll(tx, [listed(2)], place.origin, DESKTOP));
    expect(code(() => there.pairing.finishHere(id, true))).toBe('remote.pairing_invalid');
    host.db.write((tx) => there.devices.replaceAll(tx, [listed(1)], place.origin, DESKTOP));
    there.pairing.finishHere(id, true);
    expect(stateOf(there)).toBe('approved');
  });

  it('is rejected at the host and lets nobody in', () => {
    const { there, id, token, stateOf } = offered();
    there.pairing.claim({ token, ...phone }, peerOf(1));
    there.pairing.finishHere(id, false);
    expect(stateOf(there)).toBe('rejected');
    expect(there.devices.byKey(peerOf(1).key)).toBeUndefined();
  });

  it('ends at the desktop when the host does not know it any more', () => {
    const { here, id, stateOf } = offered();
    here.pairing.expiredThere(id);
    expect(['open', 'claimed']).not.toContain(stateOf(here));
    const claim = { key: peerOf(1).key, ...phone, sas: '123456' };
    here.pairing.claimedThere(id, claim);
    expect(
      code(() =>
        here.pairing.approve(
          { pairingId: id, scopes: ['read'], expiresInDays: 1 },
          'local-desktop',
        ),
      ),
    ).not.toBe('none');
  });
});

describe('the list of devices of a host', () => {
  it('holds exactly what was said, and closes what is missing or has another key', () => {
    const { devices, closed } = deviceRig(host);
    const set = (list: RoomDevice[]) =>
      host.db.write((tx) => devices.replaceAll(tx, list, place.origin, DESKTOP));
    set([listed(1)]);
    expect(devices.byKey(peerOf(1).key)).toMatchObject({ id: DEVICE, state: 'active' });
    // The same name with other keys is another device.
    set([listed(2)]);
    expect(devices.byKey(peerOf(1).key)).toBeUndefined();
    expect(devices.byKey(peerOf(2).key)).toMatchObject({ id: DEVICE });
    set([listed(2, { scopes: ['read'] })]);
    set([]);
    expect(devices.byKey(peerOf(2).key)).toBeUndefined();
    expect(closed).toEqual([`revoked ${DEVICE}`, `scopes ${DEVICE}`, `revoked ${DEVICE}`]);
  });

  it('is of the devices that are active at the desktop for this host', () => {
    const { here, id } = offered();
    here.pairing.claimedThere(id, { key: peerOf(1).key, ...phone, sas: '123456' });
    const device = here.pairing.approve(
      { pairingId: id, scopes: ['read'], expiresInDays: 1 },
      'local-desktop',
    );
    // One of this computer is not of the host.
    here.pair(peerOf(2));
    const RELAY = 'https://relay.example';
    desktop.db.conn.prepare('update remote_devices set origin = ?').run(`${RELAY}/r/room/`);
    expect(here.devices.ofHost(HOST, RELAY).map(({ deviceId }) => deviceId)).toEqual([device.id]);
    // The relay of then could have read its key, so it is not told to the host any more.
    expect(here.devices.ofHost(HOST, 'https://other.example')).toEqual([]);
    desktop.clock.advance(24 * 60 * MINUTE);
    expect(here.devices.ofHost(HOST, RELAY)).toEqual([]);
  });
});
