import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, scrypt } from 'node:crypto';
import { KodaError } from '../kernel';

/**
 * The vault's cryptography (L03 §5.1): AES-256-GCM with a random 12-byte nonce and an AAD that
 * binds each ciphertext to its row, and the scrypt KEK of the passphrase wrap. `node:crypto` only.
 */

export const DATA_KEY_BYTES = 32;
export const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Cryptographic randomness (`crypto.randomBytes` in production). Injected so tests can see it. */
export type RandomBytes = (size: number) => Buffer;

export interface Sealed {
  nonce: Buffer;
  /** Ciphertext followed by the 16-byte GCM tag (L02 §2.2 `secrets.ciphertext`). */
  ciphertext: Buffer;
}

export function seal(key: Buffer, plaintext: Buffer, aad: string, random: RandomBytes): Sealed {
  const nonce = random(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, ciphertext: Buffer.concat([body, cipher.getAuthTag()]) };
}

/** The plaintext, or `null` when authentication fails (wrong key, moved row, damaged bytes). */
export function open(key: Buffer, sealed: Sealed, aad: string): Buffer | null {
  if (sealed.nonce.length !== NONCE_BYTES || sealed.ciphertext.length < TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.nonce);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(sealed.ciphertext.subarray(sealed.ciphertext.length - TAG_BYTES));
    const body = sealed.ciphertext.subarray(0, sealed.ciphertext.length - TAG_BYTES);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    return null;
  }
}

/** `nonce ‖ ciphertext ‖ tag` in one blob (key wraps and the check value). */
export function sealPacked(key: Buffer, plaintext: Buffer, aad: string, random: RandomBytes) {
  const sealed = seal(key, plaintext, aad, random);
  return Buffer.concat([sealed.nonce, sealed.ciphertext]);
}

export function openPacked(key: Buffer, packed: Buffer, aad: string): Buffer | null {
  return open(
    key,
    { nonce: packed.subarray(0, NONCE_BYTES), ciphertext: packed.subarray(NONCE_BYTES) },
    aad,
  );
}

// ---------------------------------------------------------------------------------------------
// AAD and constants

/** Per-secret AAD (L03 §5.1): ciphertexts cannot move between rows, keys or kinds. */
export function secretAad(secretId: string, keyId: string, kind: string): string {
  return `koda-secret-v1|${secretId}|${keyId}|${kind}`;
}

export type WrapPurpose = 'passphrase' | 'recovery';

export function wrapAad(keyId: string, purpose: WrapPurpose): string {
  return `koda-vault-wrap-v1|${keyId}|${purpose}`;
}

const CHECK_PLAINTEXT = Buffer.from('koda-vault-check', 'utf8');

function checkAad(keyId: string): string {
  return `koda-vault-check-v1|${keyId}`;
}

/** `check_value`: a wrong unwrap fails it instead of producing garbage (L03 §5.1). */
export function makeCheckValue(key: Buffer, keyId: string, random: RandomBytes): Buffer {
  return sealPacked(key, CHECK_PLAINTEXT, checkAad(keyId), random);
}

export function verifyCheckValue(key: Buffer, keyId: string, check: Buffer): boolean {
  const plain = openPacked(key, check, checkAad(keyId));
  return plain !== null && plain.equals(CHECK_PLAINTEXT);
}

// ---------------------------------------------------------------------------------------------
// Passphrase KEK (L03 §5.1)

export interface ScryptCost {
  N: number;
  r: number;
  p: number;
}

/** `kdf_params` as stored (L02 §2.2): the cost and a 16-byte salt in base64. */
export interface KdfParams extends ScryptCost {
  salt: string;
}

/** N = 2^17, r = 8, p = 1: about 128 MiB and 0.5 s. */
export const DEFAULT_SCRYPT_COST: ScryptCost = { N: 2 ** 17, r: 8, p: 1 };
/** Set explicitly: Node's 32 MiB default is below what N = 2^17 needs (L03 §5.1, AC 23). */
export const SCRYPT_MAXMEM = 256 * 1024 * 1024;
const SALT_BYTES = 16;

export function newKdfParams(cost: ScryptCost, random: RandomBytes): KdfParams {
  return { ...cost, salt: random(SALT_BYTES).toString('base64') };
}

/**
 * Derives the KEK from a passphrase (NFC). Node's async `scrypt` runs on a libuv worker thread, so
 * the 0.5 s of work never blocks the event loop (L03 §5.1 "on a worker thread"). A failure of the
 * worker itself (memory) is `core.internal`, retryable (L03 §6).
 */
export function deriveKek(passphrase: string, params: KdfParams): Promise<Buffer> {
  const salt = Buffer.from(params.salt, 'base64');
  return new Promise((resolve, reject) => {
    scrypt(
      passphrase.normalize('NFC'),
      salt,
      DATA_KEY_BYTES,
      { N: params.N, r: params.r, p: params.p, maxmem: SCRYPT_MAXMEM },
      (error, key) => {
        if (error) reject(new KodaError('core.internal', { detail: `scrypt: ${error.message}` }));
        else resolve(key);
      },
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Hints (L03 §5.3)

const HINT_PREFIXES = [
  'sk-ant-',
  'sk-proj-',
  'sk-or-',
  'sk-',
  'xai-',
  'gsk_',
  'AIza',
  'ghp_',
  'glpat-',
];
const HINT_MIN_CHARS = 16;

/** `sk-ant-…4f2a` for `api-key` and `env` values of 16+ characters; null otherwise. */
export function hintFor(kind: string, value: string): string | null {
  if (kind !== 'api-key' && kind !== 'env') return null;
  if (value.length < HINT_MIN_CHARS) return null;
  const prefix = HINT_PREFIXES.find((p) => value.startsWith(p)) ?? '';
  return `${prefix}…${value.slice(-4)}`;
}
