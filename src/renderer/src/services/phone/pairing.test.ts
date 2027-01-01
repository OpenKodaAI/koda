import { afterEach, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { PairingProgress } from '@koda/contracts/views/remote';
import { sasOf } from '@koda/noise';
import { openNoiseChannel } from '../transport/noise-channel';
import { FakeCore, handTimers, settle, testRandom } from '../transport/fake-core';
import { deviceStore, newDeviceKey, type StoredDevice } from './device-key';
import { memoryKeep } from './fake-keep';
import { runPairing, type PairingDeps, type PairingRun } from './pairing';
import type { PairingCode } from './pairing-code';
import type { PairingView } from './store';

const core = vi.hoisted(() => ({
  claim: undefined as unknown as (input: unknown) => Promise<unknown>,
  progress: undefined as unknown as () => AsyncIterable<unknown>,
}));
vi.mock('../transport/phone-client', () => ({
  clientOf: () => ({
    remote: {
      pairing: {
        claim: (input: unknown) => core.claim(input),
        result: () => Promise.resolve(core.progress()),
      },
    },
  }),
}));
const ORIGIN = 'https://koda.test';
const TOKEN = 't'.repeat(43);
let run: PairingRun | undefined;
afterEach(() => run?.stop());

function setup(start?: (key: Uint8Array) => StoredDevice) {
  const fake = new FakeCore(ORIGIN);
  const devices = deviceStore(memoryKeep(), { id: ORIGIN });
  const clock = handTimers();
  const views: PairingView[] = [];
  const digits: string[] = [];
  const paired = vi.fn();
  const deps: PairingDeps = {
    devices,
    newKey: () => newDeviceKey(testRandom),
    async open(access) {
      const socket = { url: 'wss://koda.test/rpc', origin: ORIGIN, openSocket: fake.openSocket };
      const channel = await openNoiseChannel({ ...socket, ...access, timers: clock.timers }).ready;
      if ('handshakeHash' in channel) digits.push(sasOf(channel.handshakeHash));
      return channel;
    },
    fits: () => true,
    describe: () => ({ name: 'Pixel', platform: 'android' }),
    canConfirm: () => Promise.resolve(false),
    show: (view) => views.push(view),
    paired,
    timers: clock.timers,
  };
  const code: PairingCode = { token: TOKEN, coreKey: fake.key.publicKey };
  const begin = () => (run = runPairing(start?.(fake.key.publicKey) ?? code, deps));
  return { fake, devices, clock, views, digits, paired, begin };
}
/** Frames that a test sends one by one. */
function progress() {
  const waiting: (() => void)[] = [];
  const frames: Partial<PairingProgress>[] = [];
  core.progress = async function* () {
    for (;;) {
      const next = frames.shift();
      if (next) yield { type: 'items', items: [next], cursor: 0 };
      else await new Promise<void>((resolve) => waiting.push(resolve));
    }
  };
  return (next: Partial<PairingProgress>) => {
    frames.push(next);
    waiting.splice(0).forEach((go) => go());
    return settle();
  };
}

it('L24 §5.4: shows the digits of the handshake and is a device after the yes', async () => {
  const { begin, devices, digits, views, paired } = setup();
  core.claim = vi.fn(() =>
    Promise.resolve({ value: { pairingId: 'par_1', sas: digits[0] }, changeSeq: 0 }),
  );
  const say = progress();
  begin();
  await vi.waitFor(() => expect(views.at(-1)).toMatchObject({ state: 'claimed', sas: digits[0] }));
  expect(core.claim).toHaveBeenCalledWith({ token: TOKEN, name: 'Pixel', platform: 'android' });
  expect(await devices.read()).toMatchObject({ state: 'claiming', pairingId: 'par_1' });
  expect(paired).not.toHaveBeenCalled();
  await say({ state: 'approved', deviceId: 'dev_1' } as Partial<PairingProgress>);
  await vi.waitFor(() => expect(paired).toHaveBeenCalledOnce());
  expect(await devices.read()).toMatchObject({ state: 'paired', deviceId: 'dev_1' });
});

it('L24 §5.4: other digits than its own are somebody in between, and nothing is kept', async () => {
  const { begin, devices, digits, views, paired } = setup();
  core.claim = () => {
    const sas = digits[0] === '000000' ? '000001' : '000000';
    return Promise.resolve({ value: { pairingId: 'par_1', sas }, changeSeq: 0 });
  };
  progress();
  begin();
  await vi.waitFor(() => expect(views.at(-1)?.state).toBe('failed'));
  expect(views.some((view) => view.state === 'claimed')).toBe(false);
  expect(await devices.read()).toBeUndefined();
  expect(paired).not.toHaveBeenCalled();
});

it('L24 §5.4: a no from the computer ends the pairing and takes the key with it', async () => {
  const { begin, devices, digits, views } = setup();
  core.claim = () =>
    Promise.resolve({ value: { pairingId: 'par_1', sas: digits[0] }, changeSeq: 0 });
  const say = progress();
  begin();
  await vi.waitFor(() => expect(views.at(-1)?.state).toBe('claimed'));
  await say({ state: 'rejected' });
  await vi.waitFor(() => expect(views.at(-1)?.state).toBe('rejected'));
  expect(await devices.read()).toBeUndefined();
});

it('L24 §6: a phone that was away while the computer said yes finds out that it is a device', async () => {
  const { begin, devices, paired } = setup((coreKey) => ({
    ...{ key: newDeviceKey(testRandom), coreKey, state: 'claiming', pairingId: 'par_1' },
  }));
  core.progress = async function* () {
    yield* [];
    await Promise.resolve();
    throw new KodaError('rpc.forbidden');
  };
  begin();
  await vi.waitFor(() => expect(paired).toHaveBeenCalledOnce());
  expect(await devices.read()).toMatchObject({ state: 'paired' });
});

it('L24 §5.4: a code that ran out gets no word, and the phone stops after a few tries', async () => {
  const { begin, fake, clock, views } = setup();
  fake.stranger = true;
  begin();
  for (let round = 0; round < 6; round += 1) {
    await vi.waitFor(() => expect(fake.sockets).toHaveLength(round + 1));
    await settle();
    await settle();
    clock.run();
  }
  await vi.waitFor(() => expect(views.at(-1)?.state).toBe('expired'));
  expect(fake.sockets).toHaveLength(6);
});
