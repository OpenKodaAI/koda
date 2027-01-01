import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeviceChallenge } from '@koda/contracts/entities/remote';
import { createAuthenticator } from '../../../test/fixtures/m10-authenticator';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { DeviceRecord } from './ports';
import { testRandom } from './testing';
import { OPEN_MS, createVerification } from './verification';
import { readRegistration } from './webauthn';

/** The check on the device (L24 §5.9), attacked by what holds its keys but not its person. */

const origin = 'https://koda.example';
const [A, B] = ['dev_a', 'dev_b'];
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function rig() {
  const own = createAuthenticator(origin);
  const start = Buffer.alloc(32, 5).toString('base64url');
  let credential = readRegistration(own.create(start), { origin, challenge: start });
  const device = { state: 'active', confirmOnDevice: true, origin } as DeviceRecord;
  const refresh = vi.fn();
  const known = new Map([
    [A, device],
    [B, { ...device }],
  ]);
  const verification = createVerification({
    db: t.db,
    clock: t.clock,
    random: testRandom(),
    devices: { get: (id) => known.get(id) },
    credentials: {
      get: () => credential,
      counted: (_tx, _id, count) => void (credential = { ...credential, signCount: count }),
    },
    refresh,
  });
  const proof = ({ challengeId, challenge }: DeviceChallenge) => ({
    challengeId,
    assertion: own.get(challenge),
  });
  const asked = (approval: string, id = A): DeviceChallenge => {
    const challenge = verification.challengeFor(id, approval, 'digest');
    if (!challenge) throw new Error('no challenge');
    return challenge;
  };
  const locked = (id = A): DeviceChallenge | undefined => {
    try {
      verification.checkOpen(id);
      return undefined;
    } catch (error) {
      const { messageRef, code } = error as { code: string; messageRef: { params: object } };
      expect(code).toBe('remote.verification_required');
      return messageRef.params as DeviceChallenge;
    }
  };
  return { verification, proof, asked, locked, known, device };
}

it('an answer is good once, for one approval of one device', () => {
  const { verification, proof, asked } = rig();
  const one = proof(asked('apr_1'));
  expect(verification.check(A, 'apr_2', one)).toBe(false);
  expect(verification.check(B, 'apr_1', proof(asked('apr_1')))).toBe(false);
  const good = proof(asked('apr_1'));
  expect(verification.check(A, 'apr_1', good)).toBe(true);
  expect(verification.check(A, 'apr_1', good)).toBe(false);
});

it('the answer to the lock is no answer to an approval, and the other way round', () => {
  const { verification, proof, asked, locked } = rig();
  const lock = locked();
  if (!lock) throw new Error('open');
  expect(verification.check(A, 'apr_1', proof(lock))).toBe(false);
  expect(() => verification.unlock(A, proof(asked('apr_1')))).toThrow('remote.verification_failed');
  expect(locked()).toBeDefined();
});

it('a device stays open for 15 minutes after its last command', () => {
  const { verification, proof, locked } = rig();
  const lock = locked();
  if (!lock) throw new Error('open');
  verification.unlock(A, proof(lock));
  expect(locked()).toBeUndefined();
  expect(locked(B)).toBeDefined();
  t.clock.advance(OPEN_MS - 1);
  verification.accepted(A);
  t.clock.advance(OPEN_MS - 1);
  expect(locked()).toBeUndefined();
  t.clock.advance(1);
  expect(locked()).toBeDefined();
  // What is late does not open it again.
  verification.accepted(A);
  expect(locked()).toBeDefined();
});

it('a device that is removed, or no longer trusted with this, proves nothing', () => {
  const { verification, proof, asked, known, device } = rig();
  const before = proof(asked('apr_1'));
  known.set(A, { ...device, confirmOnDevice: false });
  expect(verification.check(A, 'apr_1', before)).toBe(false);
  expect(verification.confirms(A)).toBe(false);
  expect(verification.challengeFor(A, 'apr_1', 'digest')).toBeFalsy();
  known.set(A, device);
  const again = proof(asked('apr_1'));
  verification.ended(A);
  expect(verification.check(A, 'apr_1', again)).toBe(false);
});
