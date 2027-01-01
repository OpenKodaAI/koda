import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

/** A connection ends with the first of these. Its text never holds a key or a message. */
export class NoiseError extends Error {
  constructor(readonly reason: 'state' | 'message' | 'size' | 'key' | 'exhausted') {
    super(`noise: ${reason}`);
    this.name = 'NoiseError';
  }
}

export const MAX_MESSAGE = 65_535;
export const TAG_BYTES = 16;
/** Each direction gets a new key after this many messages (L24 §5.5). */
export const REKEY_AFTER = 2 ** 20;
const NONE = new Uint8Array();
const ZEROS = new Uint8Array(32);
const LAST_NONCE = 2n ** 64n - 1n;

/** 32 bits of zero, then the counter in little endian (Noise, revision 34, §12.3). */
function nonceOf(counter: bigint): Uint8Array {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, counter, true);
  return nonce;
}

/** `CipherState` of Noise §5.1 for ChaCha20-Poly1305. */
export class CipherState {
  private key: Uint8Array;
  private counter = 0n;
  private dead = false;

  constructor(key: Uint8Array) {
    this.key = Uint8Array.from(key);
  }

  encrypt(plaintext: Uint8Array, ad: Uint8Array = NONE): Uint8Array {
    this.check();
    if (plaintext.length + TAG_BYTES > MAX_MESSAGE) throw this.fail('size');
    const bytes = chacha20poly1305(this.key, nonceOf(this.counter), ad).encrypt(plaintext);
    this.counter += 1n;
    return bytes;
  }

  /** A message that was changed, repeated or moved fails, and so does everything after it. */
  decrypt(ciphertext: Uint8Array, ad: Uint8Array = NONE): Uint8Array {
    this.check();
    if (ciphertext.length < TAG_BYTES || ciphertext.length > MAX_MESSAGE) throw this.fail('size');
    let bytes: Uint8Array;
    try {
      bytes = chacha20poly1305(this.key, nonceOf(this.counter), ad).decrypt(ciphertext);
    } catch {
      throw this.fail('message');
    }
    this.counter += 1n;
    return bytes;
  }

  /** Noise §4.2. The counter goes on. */
  rekey(): void {
    this.check();
    const next = chacha20poly1305(this.key, nonceOf(LAST_NONCE), NONE).encrypt(ZEROS);
    this.key.fill(0);
    this.key = next.slice(0, 32);
    next.fill(0);
  }

  wipe(): void {
    this.dead = true;
    this.key.fill(0);
  }

  private check(): void {
    if (this.dead) throw new NoiseError('state');
    if (this.counter >= LAST_NONCE) throw this.fail('exhausted');
  }

  private fail(reason: NoiseError['reason']): NoiseError {
    this.wipe();
    return new NoiseError(reason);
  }
}
