import { CONTRACT_VERSION } from '@koda/contracts/version';
import type { CoreHello, RefusedWord } from '../transport/noise-channel';
import { openNoiseChannel, pageRandom } from '../transport/noise-channel';
import { createPhoneTransport } from '../transport/phone-transport';
import { pageVisible } from '../transport/retrying-transport';
import type { Transport } from '../transport/types';
import { canConfirm } from './biometric';
import { sideToUpdate } from './contract-fit';
import { deviceStore, newDeviceKey, type DeviceStore, type StoredDevice } from './device-key';
import { describeDevice } from './device-name';
import { indexedDbKeep, type Keep } from './keep';
import { runPairing, type PairingRun } from './pairing';
import { codeOfAddress, readPairingCode, type PairingCode } from './pairing-code';
import { nameAt, placeOf, type Place } from './place';
import { createShellUpdate, takeOver } from './shell-update';
import { createPhoneStore, type PhoneStore } from './store';

/** The phone's app around the data layer (L24 §9): its key, its pairing and what ended them. */
export interface PhoneRuntime {
  readonly place: Place;
  readonly keep: Keep;
  readonly devices: DeviceStore;
  readonly store: PhoneStore;
  transport(): Transport;
  /** The hash of the open connection. Undefined while there is none. */
  handshakeHash(): Uint8Array | undefined;
  /** Reads what the phone keeps, or the code in the address, and goes to the first screen. */
  start(fragment: string): Promise<void>;
  /** A code from the clipboard, for an app of the home screen that has a storage of its own. */
  pairWith(address: string): void;
  setUpBiometric(): Promise<void>;
  /** The person starts again after a pairing that ended. */
  startOver(): void;
  tryAgain(): void;
  /** Everything of this place, and what the page keeps for the whole origin. */
  forget(why?: 'revoked' | 'listed'): Promise<void>;
}

export interface RuntimeDeps {
  place: Place;
  keep: Keep;
  devices: DeviceStore;
  greeted: (hello: CoreHello) => Promise<'stay' | 'leave'>;
  openSocket?: (url: string) => WebSocket;
  describe: () => ReturnType<typeof describeDevice>;
  /** `koda.*` in the storage of the page, and the notifications of this browser. */
  clearPage: () => Promise<void>;
  /** Asks the browser not to clean away the key of a phone that stays paired (L24 §5.8). */
  persist?: () => void;
}

/** A mark in what the phone keeps: the computer still has a device that signed out here. */
const LISTED = 'listed';

export function createPhoneRuntime(deps: RuntimeDeps): PhoneRuntime {
  const { place, keep, devices } = deps;
  const { origin, socketUrl: url } = place;
  const overRelay = origin !== place.id;
  const store = createPhoneStore();
  const socket = deps.openSocket ? { openSocket: deps.openSocket } : {};
  let transport: Transport | undefined;
  let pairing: PairingRun | undefined;
  let hash: Uint8Array | undefined;
  /** A code that this phone was opened with while it had a key. It counts once the key is gone. */
  let next: PairingCode | undefined;

  function fits(hello: CoreHello): boolean {
    const update = sideToUpdate(hello.contractVersion, CONTRACT_VERSION, overRelay);
    if (update) store.set({ view: { at: 'incompatible', update } });
    return update === undefined;
  }
  async function forget(why?: 'revoked' | 'listed'): Promise<void> {
    hash = undefined;
    // The key goes first: whatever fails after it, this phone has no access any more.
    await devices.remove();
    await Promise.allSettled([keep.clear(), deps.clearPage()]);
    // The page loads again after a sign-out, and only this says then what is left to do.
    if (why === 'listed') await keep.put(LISTED, true).catch(() => undefined);
    store.set({ view: { at: 'unpaired', ...(why ? { why } : {}) }, own: undefined });
  }
  async function refused(word: RefusedWord): Promise<void> {
    hash = undefined;
    if (word === 'revoked') {
      await forget('revoked');
      if (next) pair(next);
      next = undefined;
    } else store.set({ view: { at: 'expired' } });
  }

  function pair(start: PairingCode | StoredDevice): void {
    pairing?.stop();
    pairing = runPairing(start, {
      devices,
      newKey: () => newDeviceKey(pageRandom),
      open: (access) => openNoiseChannel({ url, origin, ...socket, ...access }).ready,
      fits,
      describe: deps.describe,
      canConfirm,
      show(view) {
        if (store.get().view.at !== 'incompatible')
          store.set({ view: { at: 'pairing', pairing: view } });
      },
      paired() {
        deps.persist?.();
        keep.remove(LISTED).catch(() => undefined);
        store.set({ view: { at: 'app' } });
        transport?.reconnect();
      },
    });
  }

  return {
    place,
    keep,
    devices,
    store,
    handshakeHash: () => hash,
    transport: () =>
      (transport ??= createPhoneTransport({
        url,
        origin,
        ...socket,
        onVisible: pageVisible,
        async access() {
          const device = await devices.read();
          return device?.state === 'paired' ? device : undefined;
        },
        async greeted(hello) {
          if ((await deps.greeted(hello)) === 'leave') return 'leave';
          if (!fits(hello)) return 'incompatible';
          return 'stay';
        },
        connected: (current) => (hash = current),
        refused,
      })),
    async start(fragment) {
      let device: StoredDevice | undefined;
      try {
        device = await devices.read();
      } catch {
        // A private window, or a browser that keeps nothing. There is no key to lose.
        return store.set({ view: { at: 'unpaired', why: 'storage' } });
      }
      // A phone that has its access keeps it, whatever address somebody makes it open.
      const code = readPairingCode(fragment);
      if (device?.state === 'paired') {
        next = code === 'unreadable' ? undefined : code;
        deps.persist?.();
        return store.set({ view: { at: 'app' } });
      }
      if (code === 'unreadable') store.set({ view: { at: 'unpaired', why: 'unreadable' } });
      else if (code) pair(code);
      else if (device?.pairingId !== undefined) pair(device);
      else {
        const listed = await keep.get(LISTED).catch(() => undefined);
        store.set({ view: { at: 'unpaired', ...(listed ? { why: 'listed' } : {}) } });
      }
    },
    pairWith(address) {
      const code = codeOfAddress(address, origin);
      if (code === 'unreadable') store.set({ view: { at: 'unpaired', why: 'unreadable' } });
      else pair(code);
    },
    setUpBiometric: async () => pairing?.setUpBiometric(),
    startOver() {
      pairing?.stop();
      store.set({ view: { at: 'unpaired' } });
    },
    tryAgain: () => transport?.reconnect(),
    forget,
  };
}

/** `localStorage` of the origin. The keys of other rooms are in databases of their own. */
async function clearPage(place: Place): Promise<void> {
  const own = ['koda.', nameAt(place, '')];
  for (const storage of [localStorage, sessionStorage])
    for (const key of Object.keys(storage))
      if (own.some((prefix) => key.startsWith(prefix))) storage.removeItem(key);
  const registration = await navigator.serviceWorker?.getRegistration();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
}

let runtime: PhoneRuntime | undefined;
/** The one of this page. Only the phone's build calls it. */
export function phoneRuntime(): PhoneRuntime {
  if (runtime) return runtime;
  const place = placeOf(location);
  const keep = indexedDbKeep(nameAt(place, 'phone'));
  const container = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  runtime = createPhoneRuntime({
    place,
    keep,
    devices: deviceStore(keep, place),
    greeted: createShellUpdate(nameAt(place, 'updated-for'), {
      buildId: __KODA_BUILD_ID__,
      marks: sessionStorage,
      takeOver: () => (container ? takeOver(container) : Promise.resolve(false)),
      reload: () => location.reload(),
    }),
    describe: () => describeDevice(navigator.userAgent, navigator.maxTouchPoints),
    clearPage: () => clearPage(place),
    // Not every browser has it, and a no changes nothing that the person could do.
    persist: () => void navigator.storage?.persist?.().catch(() => undefined),
  });
  return runtime;
}
