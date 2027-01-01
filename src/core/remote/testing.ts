import { Initiator, keyPairFrom, newKeyPair, type KeyPair, type Transport } from '@koda/noise';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import { createEventStore, type ChangeFeed, type Db } from '../db';
import { createDomainBus, type Clock, type IdGenerator } from '../kernel';
import { createDevices } from './devices';
import { createLimits } from './limits';
import { createPairing, type ProvenPeer } from './pairing';
import type { DeviceParticipant } from './ports';

/** Helpers of the tests of remote access. Not exported from `index.ts`. */

export interface TestKernel {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
}
/** Bytes that repeat in each run. Nothing here is a real key. */
export function testRandom(seed = 7) {
  let state = seed;
  return (size: number) =>
    Uint8Array.from({ length: size }, () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state >>> 16;
    });
}
export const testKey = (seed: number): KeyPair => newKeyPair(testRandom(seed * 7_919));
export const peerOf = (seed: number, source: string | null = null): ProvenPeer => ({
  key: testKey(seed).publicKey,
  handshakeHash: testRandom(seed + 400)(32),
  source,
});
export const DEFAULT_SCOPES: readonly DeviceScope[] = ['read', 'chat'];
export const place = { origin: 'http://localhost:7319', coreKey: testKey(1).publicKey };

/** Devices and pairings over a real database, without any connection. */
export function deviceRig(t: TestKernel, participants: DeviceParticipant[] = []) {
  const base = { ...t, events: createEventStore(t), domainBus: createDomainBus(), participants };
  const closed: string[] = [];
  const finished: (Uint8Array | null)[] = [];
  const devices = createDevices({
    ...base,
    close: (id, why) => void closed.push(`${why} ${id}`),
  });
  const limits = createLimits(t);
  const pairing = createPairing({
    ...base,
    random: testRandom(),
    limits,
    devices,
    lifetimeDays: () => 30,
    finished: (key) => void finished.push(key),
  });
  const start = (scopes = DEFAULT_SCOPES) => {
    const started = pairing.start({ scopes }, place, 'local-desktop');
    return { ...started, token: tokenOf(started.url) };
  };
  const pair = (peer: ProvenPeer, scopes = DEFAULT_SCOPES, days: number | null = 30) => {
    const { token } = start(scopes);
    const { pairingId } = pairing.claim({ token, name: 'Phone', platform: 'ios' }, peer);
    return pairing.approve({ pairingId, scopes, expiresInDays: days }, 'local-desktop');
  };
  const eventNames = () =>
    t.db.conn.prepare('select name from events order by seq').pluck().all() as string[];
  return { devices, limits, pairing, closed, finished, start, pair, eventNames };
}

export function tokenOf(url: string): string {
  return new URLSearchParams(new URL(url).hash.slice(1)).get('t') ?? '';
}
export function coreKeyOf(url: string): Uint8Array {
  const text = new URLSearchParams(new URL(url).hash.slice(1)).get('k') ?? '';
  return Uint8Array.from(Buffer.from(text, 'base64url'));
}
export { Initiator, keyPairFrom, type KeyPair, type Transport };
