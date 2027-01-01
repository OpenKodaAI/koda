import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sasOf } from '@koda/noise';
import { isKodaError } from '../kernel';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { pairingStream } from './pairing-stream';
import { coreKeyOf, deviceRig, peerOf, place, tokenOf } from './testing';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());
const MINUTE = 60_000;
const phone = { name: 'Phone', platform: 'ios' } as const;

function code(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (isKodaError(error)) return error.code;
    throw error;
  }
  return 'none';
}

describe('pairing by a code', () => {
  it('L24 AC 6: a token works once, and not after five minutes', () => {
    const { pairing, start } = deviceRig(t);
    const { token } = start();
    pairing.claim({ token, ...phone }, peerOf(1));
    expect(code(() => pairing.claim({ token, ...phone }, peerOf(2)))).toBe(
      'remote.pairing_invalid',
    );
    const second = start();
    t.clock.advance(5 * MINUTE);
    expect(code(() => pairing.claim({ token: second.token, ...phone }, peerOf(2)))).toBe(
      'remote.pairing_expired',
    );
  });

  it('L24 AC 7: failed claim 21 within an hour locks pairing until a new one starts here', () => {
    const { pairing, start } = deviceRig(t);
    const { token } = start();
    const wrong = () => pairing.claim({ token: 'A'.repeat(43), ...phone }, peerOf(3));
    const codes = Array.from({ length: 21 }, () => code(wrong));
    expect(new Set(codes.slice(0, 20))).toEqual(new Set(['remote.pairing_invalid']));
    expect(codes[20]).toBe('remote.pairing_locked');
    // The right token of the same pairing is refused too, and time alone does not open it.
    expect(code(() => pairing.claim({ token, ...phone }, peerOf(1)))).toBe('remote.pairing_locked');
    t.clock.advance(24 * 60 * MINUTE);
    expect(code(wrong)).toBe('remote.pairing_locked');
    const next = start();
    expect(code(() => pairing.claim({ token: next.token, ...phone }, peerOf(1)))).toBe('none');
  });

  it('forgets failures after an hour', () => {
    const { pairing } = deviceRig(t);
    const wrong = () => code(() => pairing.claim({ token: 'A'.repeat(43), ...phone }, peerOf(3)));
    for (let i = 0; i < 20; i += 1) wrong();
    t.clock.advance(60 * MINUTE);
    expect(wrong()).toBe('remote.pairing_invalid');
  });

  it('refuses a source that claims too often before it looks at the token', () => {
    const { pairing, start } = deviceRig(t);
    const { token } = start();
    for (let i = 0; i < 5; i += 1)
      code(() => pairing.claim({ token: 'A'.repeat(43), ...phone }, peerOf(3, '10.0.0.9')));
    expect(code(() => pairing.claim({ token, ...phone }, peerOf(3, '10.0.0.9')))).toBe(
      'remote.rate_limited',
    );
    expect(code(() => pairing.claim({ token, ...phone }, peerOf(4, '10.0.0.8')))).toBe('none');
  });

  it('puts the token only in the fragment and only its hash in the database', () => {
    const { start } = deviceRig(t);
    const { url, qr, token } = start();
    expect(qr).toBe(url);
    expect(new URL(url).pathname + new URL(url).search).toBe('/pair');
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(coreKeyOf(url)).toEqual(place.coreKey);
    const stored = JSON.stringify([
      t.db.conn.prepare('select id, hex(token_hash), scopes from remote_pairings').all(),
      t.db.conn.prepare('select payload from events').all(),
    ]);
    expect(stored).not.toContain(token);
  });

  it('gives the digits of the handshake, and the same ones when the phone comes back', () => {
    const { pairing, start } = deviceRig(t);
    const { token } = start();
    const first = peerOf(1);
    const claimed = pairing.claim({ token, ...phone }, first);
    expect(claimed.sas).toBe(sasOf(first.handshakeHash));
    const back = { ...first, handshakeHash: peerOf(9).handshakeHash };
    expect(pairing.claim({ token, ...phone }, back)).toEqual(claimed);
    expect(pairing.claimedBy(first.key)).toBe(true);
    expect(pairing.claimedBy(peerOf(2).key)).toBe(false);
  });

  it('ends the old pairing when another one starts, and the live one when the server stops', () => {
    const { pairing, start, finished } = deviceRig(t);
    const first = start();
    const second = start();
    expect(code(() => pairing.claim({ token: first.token, ...phone }, peerOf(1)))).toBe(
      'remote.pairing_expired',
    );
    const { pairingId } = pairing.claim({ token: second.token, ...phone }, peerOf(1));
    pairing.stop();
    expect(Buffer.from(finished.at(-1) ?? [])).toEqual(Buffer.from(peerOf(1).key));
    const approve = () =>
      pairing.approve({ pairingId, scopes: ['read'], expiresInDays: 30 }, 'local-desktop');
    expect(code(approve)).toBe('remote.pairing_invalid');
    expect(t.clock.nextDueIn()).toBeUndefined();
  });

  it('expires a pairing that was live when the desktop closed', () => {
    const { token } = deviceRig(t).start();
    const again = deviceRig(t);
    again.pairing.stop();
    expect(code(() => again.pairing.claim({ token, ...phone }, peerOf(1)))).toBe(
      'remote.pairing_expired',
    );
  });

  it('makes one device from one approval, and none before a claim', () => {
    const { pairing, devices, start } = deviceRig(t);
    const { token, pairingId } = start();
    const approve = () =>
      pairing.approve({ pairingId, scopes: ['read'], expiresInDays: 30 }, 'local-desktop');
    expect(code(approve)).toBe('remote.pairing_invalid');
    pairing.claim({ token, ...phone }, peerOf(1));
    const device = approve();
    expect(device).toMatchObject({ name: 'Phone', platform: 'ios', origin: place.origin });
    expect(code(approve)).toBe('remote.pairing_invalid');
    expect(devices.list()).toHaveLength(1);
  });

  it('refuses a key that is a device already', () => {
    const { pairing, pair, start, devices } = deviceRig(t);
    pair(peerOf(1));
    const { token } = start();
    expect(code(() => pairing.claim({ token, ...phone }, peerOf(1)))).toBe(
      'remote.pairing_invalid',
    );
    expect(devices.list()).toHaveLength(1);
  });

  it('hands the device to who keeps something of the pairing, in the same transaction', () => {
    const seen: string[] = [];
    const rig = deviceRig(t, [
      {
        paired(tx, pairingId, deviceId) {
          const inside = tx.conn.prepare('select device_id from remote_pairings where id = ?');
          seen.push(`${pairingId} ${deviceId} ${String(inside.pluck().get(pairingId))}`);
          throw new Error('stop');
        },
      },
    ]);
    const { token, pairingId } = rig.start();
    rig.pairing.claim({ token, ...phone }, peerOf(1));
    expect(() =>
      rig.pairing.approve({ pairingId, scopes: ['read'], expiresInDays: 1 }, 'local-desktop'),
    ).toThrow('stop');
    const [, device, inside] = seen[0]?.split(' ') ?? [];
    expect(inside).toBe(device);
    expect(rig.devices.list()).toEqual([]);
    expect(rig.pairing.claimedBy(peerOf(1).key)).toBe(true);
  });

  it('streams each state once and ends after the last one', async () => {
    const { pairing, start } = deviceRig(t);
    const { token, pairingId } = start();
    const stream = pairingStream(t.clock, pairing.watch(pairingId, undefined), undefined);
    const next = async () => (await stream.next()).value as unknown;
    expect(await next()).toMatchObject({ items: [{ pairingId, state: 'open' }], cursor: 1 });
    const second = next();
    const { sas } = pairing.claim({ token, ...phone }, peerOf(1));
    expect(await second).toMatchObject({ items: [{ state: 'claimed', sas, name: 'Phone' }] });
    const phoneStream = pairingStream(t.clock, pairing.watch(pairingId, peerOf(1)), undefined);
    expect((await phoneStream.next()).value).toMatchObject({ items: [{ state: 'claimed' }] });
    await phoneStream.return();
    expect(code(() => pairing.watch(pairingId, peerOf(2)))).toBe('remote.pairing_invalid');
    const third = next();
    pairing.reject(pairingId);
    pairing.reject(pairingId);
    expect(await third).toMatchObject({ items: [{ state: 'rejected' }], cursor: 3 });
    expect(await next()).toEqual({ type: 'end', reason: 'completed' });
    expect(t.clock.nextDueIn()).toBeUndefined();
  });

  it('deletes what is older than a day', () => {
    const { pairing, start } = deviceRig(t);
    start();
    t.clock.advance(25 * 60 * MINUTE);
    pairing.prune();
    expect(t.db.conn.prepare('select count(*) from remote_pairings').pluck().get()).toBe(0);
    expect(tokenOf(start().url)).toHaveLength(43);
  });
});
