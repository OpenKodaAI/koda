import type { PairingProgress } from '@koda/contracts/views/remote';
import { KodaError, toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { sasOf, type KeyPair } from '@koda/noise';
import { clientOf } from '../transport/phone-client';
import type { ChannelEnd, CoreHello, NoiseChannel } from '../transport/noise-channel';
import { backoffDelay } from '../transport/retrying-transport';
import { realTimers, type Timers } from '../transport/types';
import { register } from './biometric';
import type { DeviceStore, StoredDevice } from './device-key';
import type { PairingCode } from './pairing-code';
import type { PairingView } from './store';

/** The phone's half of a pairing (L24 §4.2, §5.4), from the code to the yes of the computer. */
export interface PairingDeps {
  devices: DeviceStore;
  newKey(): KeyPair;
  open(access: { key: KeyPair; coreKey: Uint8Array }): Promise<NoiseChannel | ChannelEnd>;
  /** False when this shell cannot talk to that Core. The screen says so. */
  fits(hello: CoreHello): boolean;
  describe(): { name: string; platform: PairingProgress['platform'] & string };
  canConfirm(): Promise<boolean>;
  show(view: PairingView): void;
  paired(): void;
  timers?: Timers;
}

export interface PairingRun {
  /** Offers the key of the finger or the face while the digits are on the screen. */
  setUpBiometric(): Promise<void>;
  stop(): void;
}

/** Every key of a pairing that ended gets 4401 without a word (R4788). */
const UNKNOWN = 4401;
const TRIES = 5;
const FINAL = ['rejected', 'expired', 'failed'];

export function runPairing(start: PairingCode | StoredDevice, deps: PairingDeps): PairingRun {
  const { devices, timers = realTimers } = deps;
  let device: StoredDevice =
    'token' in start ? { key: deps.newKey(), coreKey: start.coreKey, state: 'claiming' } : start;
  let view: PairingView = { state: 'connecting', biometric: 'unavailable' };
  let live: { channel: NoiseChannel; client: KodaClient } | undefined;
  let stopped = false;
  let waiting: unknown;
  let tries = 0;
  /** Of each connection that sent the claim. The Core keeps the ones of the first that arrived. */
  const digits = new Set<string>();

  function show(change: Partial<PairingView>): void {
    if (stopped) return;
    view = { ...view, ...change };
    deps.show(view);
  }
  async function finish(change: Partial<PairingView>): Promise<void> {
    if (view.state !== 'approved') await devices.remove().catch(() => undefined);
    show(change);
    stop();
  }
  function stop(): void {
    stopped = true;
    timers.clearTimeout(waiting);
    live?.channel.close();
  }
  async function approved(deviceId: string | undefined): Promise<void> {
    device = { ...device, state: 'paired', ...(deviceId === undefined ? {} : { deviceId }) };
    await devices.write(device);
    if (stopped) return;
    show({ state: 'approved' });
    stop();
    deps.paired();
  }

  async function claim(channel: NoiseChannel, client: KodaClient, token: string): Promise<void> {
    digits.add(sasOf(channel.handshakeHash));
    const { value } = await client.remote.pairing.claim({ token, ...deps.describe() });
    // Both ends compute the digits. Another number means that somebody stands in between.
    if (!digits.has(value.sas)) throw new KodaError('remote.pairing_invalid', { detail: 'digits' });
    device = { ...device, pairingId: value.pairingId };
    await devices.write(device);
    show({ state: 'claimed', sas: value.sas });
  }
  async function follow(client: KodaClient): Promise<void> {
    const pairingId = device.pairingId as PairingProgress['pairingId'];
    for await (const frame of await client.remote.pairing.result({ pairingId })) {
      if (frame.type !== 'items') continue;
      const progress = frame.items.at(-1);
      if (!progress) continue;
      if (progress.state === 'approved') return approved(progress.deviceId);
      if (FINAL.includes(progress.state)) return finish({ state: progress.state });
      show({ state: progress.state, ...(progress.sas ? { sas: progress.sas } : {}) });
    }
  }
  async function attempt(): Promise<void> {
    const channel = await deps.open(device);
    if (stopped) return;
    if ('code' in channel) {
      if (channel.code !== UNKNOWN || tries < TRIES) return again();
      return finish({ state: 'expired' });
    }
    if (!deps.fits(channel.hello)) return finish({ state: 'failed' });
    live = { channel, client: clientOf(channel) };
    tries = 0;
    const { client } = live;
    try {
      if (device.pairingId === undefined && 'token' in start)
        await claim(channel, client, start.token);
      if (view.biometric !== 'set' && (await deps.canConfirm())) show({ biometric: 'offered' });
      await follow(client);
      if (!stopped) again();
    } catch (error) {
      await failed(toKodaError(error));
    } finally {
      live = undefined;
    }
  }
  async function failed(error: KodaError): Promise<void> {
    if (stopped) return;
    if (error.code === 'core.unavailable') return again();
    // The computer said yes while this phone was away: the key is a device's now, and a device has
    // no pairing to ask about.
    if (error.code === 'rpc.forbidden' && device.pairingId !== undefined)
      return approved(undefined);
    await finish({ state: 'failed', error: error.code });
  }
  /** The phone lost the connection. The pairing lives on for its five minutes (L24 §6). */
  function again(): void {
    timers.clearTimeout(waiting);
    waiting = timers.setTimeout(
      run,
      backoffDelay(tries, () => 0.5),
    );
    tries += 1;
  }
  function run(): void {
    if (stopped) return;
    attempt().catch((error: unknown) => failed(toKodaError(error)));
  }

  show({});
  if ('token' in start) devices.write(device).then(run, () => finish({ state: 'failed' }));
  else run();

  return {
    async setUpBiometric() {
      const now = live;
      if (!now || device.pairingId === undefined) return;
      show({ biometric: 'asking' });
      try {
        const credential = await register(now.channel.handshakeHash, deps.describe().name);
        const pairingId = device.pairingId as PairingProgress['pairingId'];
        await now.client.remote.pairing.registerWebauthn({ pairingId, ...credential });
        device = { ...device, credentialId: credential.credentialId };
        await devices.write(device);
        show({ biometric: 'set' });
      } catch {
        // The person said no, or the browser did. The pairing goes on without it.
        show({ biometric: 'offered' });
      }
    },
    stop,
  };
}
