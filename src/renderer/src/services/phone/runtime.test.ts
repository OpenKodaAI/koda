import { afterEach, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { newKeyPair } from '@koda/noise';
import type { Transport } from '../transport/types';
import { FakeCore, testRandom } from '../transport/fake-core';
import { toBase64Url } from './bytes';
import { deviceStore } from './device-key';
import { memoryKeep } from './fake-keep';
import { createPhoneRuntime } from './runtime';

vi.mock('../transport/phone-client', () => ({
  clientOf: () => ({
    remote: {
      pairing: { claim: () => Promise.reject(new KodaError('remote.pairing_expired')) },
    },
  }),
}));

const ORIGIN = 'https://koda.test';
const code = `#v=1&t=${'t'.repeat(43)}&k=${toBase64Url(newKeyPair(testRandom).publicKey)}`;
let transport: Transport | undefined;
afterEach(() => transport?.dispose());

async function paired() {
  const fake = new FakeCore(ORIGIN);
  fake.hello = { coreBuildId: 'build-1', contractVersion: CONTRACT_VERSION };
  const keep = memoryKeep();
  const devices = deviceStore(keep, { id: ORIGIN });
  const key = newKeyPair(testRandom);
  await devices.write({ key, coreKey: fake.key.publicKey, state: 'paired', deviceId: 'dev_1' });
  const clearPage = vi.fn(() => Promise.resolve());
  const persist = vi.fn();
  const runtime = createPhoneRuntime({
    place: { id: ORIGIN, origin: ORIGIN, socketUrl: 'wss://koda.test/rpc' },
    keep,
    devices,
    greeted: () => Promise.resolve('stay'),
    openSocket: fake.openSocket,
    describe: () => ({ name: 'Pixel', platform: 'android' }),
    clearPage,
    persist,
  });
  return { fake, devices, keep, clearPage, persist, runtime };
}

it('L24 §5.4: a paired phone keeps its access, whatever code it is opened with', async () => {
  const { devices, persist, runtime } = await paired();
  await runtime.start(code);
  expect(runtime.store.get().view).toEqual({ at: 'app' });
  // Its key must not go when the browser cleans up.
  expect(persist).toHaveBeenCalledOnce();
  expect(await devices.read()).toMatchObject({ state: 'paired', deviceId: 'dev_1' });
});

it('R4899: a new code counts in the same visit once the computer took the access away', async () => {
  const { fake, devices, runtime } = await paired();
  await runtime.start(code);
  transport = runtime.transport();
  await vi.waitFor(() => expect(fake.sockets).toHaveLength(1));
  await vi.waitFor(() => expect(runtime.handshakeHash()).toBeDefined());
  const old = (await devices.read())?.key.publicKey;
  fake.last.says('{"refused":"revoked"}');
  fake.last.closes(4401);
  // The pairing of the code opens a socket of its own, with a key of its own.
  await vi.waitFor(() => expect(fake.sockets.length).toBeGreaterThan(1));
  expect((await devices.read())?.key.publicKey).not.toEqual(old);
  runtime.startOver();
});

it('L24 §6: a phone whose access ran out keeps its key', async () => {
  const { fake, devices, runtime } = await paired();
  await runtime.start('');
  transport = runtime.transport();
  await vi.waitFor(() => expect(runtime.handshakeHash()).toBeDefined());
  fake.last.says('{"refused":"expired"}');
  fake.last.closes(4401);
  await vi.waitFor(() => expect(runtime.store.get().view).toEqual({ at: 'expired' }));
  expect(await devices.read()).toMatchObject({ state: 'paired' });
});

it('L24 §5.8: an address of another computer is no code for this app', async () => {
  const { devices, runtime } = await paired();
  await runtime.start('');
  runtime.pairWith(`https://koda.test.evil.test/pair${code}`);
  expect(runtime.store.get().view).toEqual({ at: 'unpaired', why: 'unreadable' });
  expect(await devices.read()).toMatchObject({ state: 'paired' });
});

it('L24 §6: a sign-out leaves nothing of this place on the phone', async () => {
  const { keep, clearPage, runtime } = await paired();
  await keep.put('locale', 'pt-BR');
  await runtime.start('');
  await runtime.forget();
  expect(keep.all.size).toBe(0);
  expect(clearPage).toHaveBeenCalledOnce();
  expect(runtime.store.get().view).toEqual({ at: 'unpaired' });
});

it('R5427: what the computer did not hear of stays readable after a reload, until the next pairing', async () => {
  const { keep, devices, runtime } = await paired();
  await runtime.start('');
  await runtime.forget('listed');
  expect(await devices.read()).toBeUndefined();
  expect([...keep.all.keys()]).toEqual(['listed']);
  await runtime.start('');
  expect(runtime.store.get().view).toEqual({ at: 'unpaired', why: 'listed' });
  await runtime.forget();
  await runtime.start('');
  expect(runtime.store.get().view).toEqual({ at: 'unpaired' });
});
