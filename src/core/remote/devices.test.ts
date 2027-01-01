import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { deviceView } from './device-rows';
import { DEFAULT_SCOPES, deviceRig, peerOf, place } from './testing';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());
const DAY = 86_400_000;
const refused = (code: string) => expect.objectContaining({ code }) as unknown;

describe('the registry of devices', () => {
  it('knows a device by its key and gives its scopes only while it is active', () => {
    const { devices, pair } = deviceRig(t);
    const device = pair(peerOf(1), ['read', 'approve'], 2);
    expect(devices.byKey(peerOf(1).key)?.id).toBe(device.id);
    expect(devices.byKey(peerOf(2).key)).toBeUndefined();
    expect(devices.byKey(new Uint8Array(3))).toBeUndefined();
    expect(devices.scopesOf(`device:${device.id}`)).toEqual(['read', 'approve']);
    expect(devices.scopesOf('device:dev_nobody')).toEqual([]);
    expect(devices.scopesOf('pairing')).toEqual([]);
    expect(devices.scopesOf('local-desktop')).toEqual([]);
    // To the millisecond, also when nothing swept the table yet.
    t.clock.advance(2 * DAY - 1);
    expect(devices.scopesOf(`device:${device.id}`)).toHaveLength(2);
    t.clock.advance(1);
    expect(devices.scopesOf(`device:${device.id}`)).toEqual([]);
  });

  it('expires and renews, but a removed device stays removed', () => {
    const { devices, pair, closed, eventNames } = deviceRig(t);
    const { id } = pair(peerOf(1), DEFAULT_SCOPES, 1);
    t.clock.advance(DAY);
    expect(devices.byKey(peerOf(1).key)?.state).toBe('expired');
    expect(closed).toEqual([`expired ${id}`]);
    expect(devices.renew(id, 30, 'local-desktop')).toMatchObject({
      state: 'active',
      expiresAt: t.clock.now() + 30 * DAY,
    });
    devices.revoke(id, 'local-desktop');
    devices.revoke(id, 'local-desktop');
    expect(devices.get(id)?.state).toBe('revoked');
    expect(() => devices.renew(id, 30, 'local-desktop')).toThrow(refused('remote.device_revoked'));
    expect(closed).toEqual([`expired ${id}`, `revoked ${id}`]);
    expect(eventNames().slice(-4)).toEqual([
      'remote.device_paired',
      'remote.device_expired',
      'remote.device_renewed',
      'remote.device_revoked',
    ]);
  });

  it('L24 AC 11: a device without an end is there ten years later, and can get one', () => {
    const { devices, pair, closed } = deviceRig(t);
    const { id } = pair(peerOf(1), DEFAULT_SCOPES, null);
    t.clock.advance(3_650 * DAY);
    expect(devices.byKey(peerOf(1).key)?.state).toBe('active');
    expect(devices.scopesOf(`device:${id}`)).toEqual([...DEFAULT_SCOPES]);
    devices.renew(id, 1, 'local-desktop');
    t.clock.advance(DAY);
    expect(devices.get(id)?.state).toBe('expired');
    expect(devices.renew(id, null, 'local-desktop').state).toBe('active');
    t.clock.advance(3_650 * DAY);
    expect(devices.get(id)?.state).toBe('active');
    expect(closed).toEqual([`expired ${id}`]);
  });

  it('says who removed the device, deletes its subscription and tells the other owners', () => {
    const revoked = vi.fn();
    const ended = vi.fn();
    const { devices, pair } = deviceRig(t, [{ revoked, ended }]);
    const { id } = pair(peerOf(1));
    t.db.write(({ conn }) => {
      conn
        .prepare(
          `insert into remote_push_subscriptions (device_id, endpoint, p256dh, auth, created_at)
           values (?, 'https://push.test/x', zeroblob(65), zeroblob(16), 1)`,
        )
        .run(id);
    });
    devices.revoke(id, `device:${id}`);
    const left = t.db.conn.prepare('select count(*) from remote_push_subscriptions').pluck().get();
    expect(left).toBe(0);
    expect(revoked).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith(id, 'revoked');
    const event = t.db.conn
      .prepare("select principal, audit, payload from events where name = 'remote.device_revoked'")
      .get();
    expect(event).toEqual({
      principal: `device:${id}`,
      audit: 1,
      payload: JSON.stringify({ deviceId: id, reason: 'self' }),
    });
  });

  it('writes the last contact at most once a minute', () => {
    const { devices, pair } = deviceRig(t);
    const { id } = pair(peerOf(1));
    const start = t.clock.now();
    devices.seen(id, '10.0.0.1');
    t.clock.advance(59_999);
    devices.seen(id, '10.0.0.2');
    expect(devices.get(id)).toMatchObject({ lastSeenAt: start, lastSource: '10.0.0.1' });
    t.clock.advance(1);
    devices.seen(id, '10.0.0.2');
    expect(devices.get(id)).toMatchObject({ lastSeenAt: start + 60_000, lastSource: '10.0.0.2' });
    devices.seen('dev_nobody', null);
  });

  it('closes the connections when a scope goes away and not when one is added', () => {
    const { devices, pair, closed } = deviceRig(t);
    const { id } = pair(peerOf(1));
    devices.update({ id, scopes: ['read', 'chat', 'observe'], name: 'Tablet' });
    expect(closed).toEqual([]);
    devices.update({ id, scopes: ['read'] });
    expect(closed).toEqual([`scopes ${id}`]);
    expect(devices.get(id)).toMatchObject({ name: 'Tablet', scopes: ['read'] });
    expect(() => devices.update({ id, confirmOnDevice: true })).toThrow(
      refused('remote.webauthn_missing'),
    );
    expect(() => devices.update({ id: 'dev_nobody' })).toThrow(refused('remote.device_not_found'));
  });

  it('gives nothing for scopes that somebody damaged', () => {
    const { devices, pair } = deviceRig(t);
    const { id } = pair(peerOf(1));
    t.db.write(({ conn }) =>
      conn.prepare('update remote_devices set scopes = \'["read","root"]\'').run(),
    );
    expect(devices.scopesOf(`device:${id}`)).toEqual([]);
  });

  it('marks the device of another address, and the one that asks', () => {
    const { pair } = deviceRig(t);
    const device = pair(peerOf(1));
    const at = (origin: string | null, relayUrl: string | null = null) => ({ origin, relayUrl });
    const own = deviceView(device, `device:${device.id}`, at(place.origin));
    expect(own).toMatchObject({ current: true, lastSeenAt: null });
    expect(own).not.toHaveProperty('stranded');
    expect(deviceView(device, 'local-desktop', at(null))).not.toHaveProperty('stranded');
    expect(deviceView(device, 'local-desktop', at('https://desk.local:7319'))).toMatchObject({
      current: false,
      stranded: true,
    });
    // One of the room of a host came through the relay of then.
    const there = {
      ...device,
      hostId: 'hst_01JF0000000000000000000000',
      origin: 'https://relay.example/r/room/',
    };
    const seen = (relayUrl: string | null) =>
      deviceView(there, 'local-desktop', at(place.origin, relayUrl));
    expect(seen('https://Relay.example/')).not.toHaveProperty('stranded');
    expect(seen('https://other.example')).toMatchObject({ stranded: true });
  });

  it('removes all of them at once', () => {
    const { devices, pair, closed } = deviceRig(t);
    const ids = [pair(peerOf(1)).id, pair(peerOf(2)).id];
    devices.revoke(ids[0] ?? '', 'local-desktop');
    closed.length = 0;
    expect(devices.revokeAll()).toEqual({ revoked: 1 });
    expect(closed).toEqual([`revoked ${ids[1] ?? ''}`]);
    expect(devices.revokeAll()).toEqual({ revoked: 0 });
  });
});
