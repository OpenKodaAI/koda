import { keyPairFrom, newKeyPair, type KeyPair, type RandomBytes } from '@koda/noise';
import type { Keep } from './keep';
import type { Place } from './place';

/**
 * The key of this phone (L24 §5.4): made here, never sent, and kept only wrapped by an AES-GCM key
 * that no script can read.
 */
export interface StoredDevice {
  key: KeyPair;
  coreKey: Uint8Array;
  /** `claiming`: the code was read and the computer has not said yes. */
  state: 'claiming' | 'paired';
  pairingId?: string;
  deviceId?: string;
  /** The credential that this phone confirms with (L24 §5.9). */
  credentialId?: string;
}

const RECORD = 'device';
type Bytes = Uint8Array<ArrayBuffer>;

interface Row {
  v: 1;
  wrapKey: CryptoKey;
  iv: Bytes;
  wrapped: ArrayBuffer;
  coreKey: Bytes;
  state: StoredDevice['state'];
  pairingId?: string;
  deviceId?: string;
  credentialId?: string;
}

export interface DeviceStore {
  read(): Promise<StoredDevice | undefined>;
  write(device: StoredDevice): Promise<void>;
  remove(): Promise<void>;
}

const copy = (bytes: Uint8Array): Bytes => Uint8Array.from(bytes);
const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && (value as { v?: unknown }).v === 1;

export function deviceStore(
  keep: Keep,
  place: Pick<Place, 'id'>,
  webCrypto: Pick<Crypto, 'subtle' | 'getRandomValues'> = crypto,
): DeviceStore {
  // A wrapped key that was copied to another place does not open there.
  const additionalData = new TextEncoder().encode(`koda:${place.id}`);
  return {
    async read() {
      const row = await keep.get(RECORD);
      if (!isRow(row)) return undefined;
      const params = { name: 'AES-GCM', iv: row.iv, additionalData };
      const secret = await webCrypto.subtle.decrypt(params, row.wrapKey, row.wrapped);
      return {
        key: keyPairFrom(new Uint8Array(secret)),
        coreKey: row.coreKey,
        state: row.state,
        ...(row.pairingId === undefined ? {} : { pairingId: row.pairingId }),
        ...(row.deviceId === undefined ? {} : { deviceId: row.deviceId }),
        ...(row.credentialId === undefined ? {} : { credentialId: row.credentialId }),
      };
    },
    async write({ key, coreKey, ...rest }) {
      const wrapKey = await webCrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const iv = webCrypto.getRandomValues(new Uint8Array(12));
      const params = { name: 'AES-GCM', iv, additionalData };
      const wrapped = await webCrypto.subtle.encrypt(params, wrapKey, copy(key.secretKey));
      await keep.put(RECORD, {
        ...{ v: 1, wrapKey, iv, wrapped, coreKey: copy(coreKey) },
        ...rest,
      } satisfies Row);
    },
    remove: () => keep.remove(RECORD),
  };
}

export const newDeviceKey = (random: RandomBytes): KeyPair => newKeyPair(random);
