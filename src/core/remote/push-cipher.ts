import { createCipheriv, createECDH, hkdfSync } from 'node:crypto';
import { KodaError } from '../kernel';

/** A message that only the browser of the device can read (RFC 8291 over RFC 8188, one record). */

const CURVE = 'prime256v1';
const RECORD_BYTES = 4_096;
/** Every length up to a step looks the same to the push service. */
export const STEP_BYTES = 256;
/** Salt, size of a record, length of the key, and the key (RFC 8188 §2.1). */
const HEAD_BYTES = 16 + 4 + 1 + 65;
/** With the mark of the last record. A push service may refuse a body above 4,096 bytes (RFC 8030). */
const PLAIN_BYTES = RECORD_BYTES - HEAD_BYTES - 16;
/** The longest text that fits. */
export const TEXT_MAX = PLAIN_BYTES - 1;

export interface PushKeys {
  /** The public key of the browser, 65 bytes. */
  readonly p256dh: Uint8Array;
  readonly auth: Uint8Array;
}

/** A point of the curve, or nobody could ever read what is sent to it. */
export function isPublicKey(point: Uint8Array): boolean {
  try {
    const own = createECDH(CURVE);
    own.generateKeys();
    own.computeSecret(point);
    return point.length === 65;
  } catch {
    return false;
  }
}

const hkdf = (key: Uint8Array, salt: Uint8Array, info: Uint8Array | string, size: number) =>
  Buffer.from(hkdfSync('sha256', key, salt, info, size));

/** `secret`: 32 random bytes and `salt`: 16, new for each message. */
export function sealPush(
  text: Uint8Array,
  to: PushKeys,
  { secret, salt }: { secret: Uint8Array; salt: Uint8Array },
  step = STEP_BYTES,
): Buffer {
  if (text.length > TEXT_MAX) throw new KodaError('core.internal', { detail: 'push size' });
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(secret);
  const own = ecdh.getPublicKey();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), to.p256dh, own]);
  const material = hkdf(ecdh.computeSecret(to.p256dh), to.auth, info, 32);
  const key = hkdf(material, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdf(material, salt, 'Content-Encoding: nonce\0', 12);

  // The last step is shorter, because the record ends there.
  const size = Math.min(Math.ceil((text.length + 1) / step) * step, PLAIN_BYTES);
  const padding = Buffer.alloc(size - text.length - 1);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(RECORD_BYTES, 0);
  head.writeUInt8(own.length, 4);
  // 2 marks the last record.
  const body = [cipher.update(Buffer.concat([text, Buffer.from([2]), padding])), cipher.final()];
  return Buffer.concat([salt, head, own, ...body, cipher.getAuthTag()]);
}
