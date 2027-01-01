import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { CipherState, MAX_MESSAGE, NoiseError, TAG_BYTES } from './cipher';
import { Transport } from './transport';

/**
 * `Noise_IK_25519_ChaChaPoly_SHA256` (Noise Protocol Framework, revision 34; L24 §5.5).
 *
 *     <- s
 *     ...
 *     -> e, es, s, ss
 *     <- e, ee, se
 *
 * The one who starts knows the static key of the other. The other learns the key of the first from
 * message 1 and decides who that is.
 */
export const PROTOCOL_NAME = 'Noise_IK_25519_ChaChaPoly_SHA256';
export const KEY_BYTES = 32;
const NONE = new Uint8Array();

export interface KeyPair {
  readonly secretKey: Uint8Array;
  readonly publicKey: Uint8Array;
}
export type RandomBytes = (length: number) => Uint8Array;

export function keyPairFrom(secretKey: Uint8Array): KeyPair {
  if (secretKey.length !== KEY_BYTES) throw new NoiseError('key');
  const own = Uint8Array.from(secretKey);
  return { secretKey: own, publicKey: x25519.getPublicKey(own) };
}
export const newKeyPair = (random: RandomBytes): KeyPair => keyPairFrom(random(KEY_BYTES));

/** Refuses a public key of small order: the shared secret would be zero for everybody. */
function dh(own: KeyPair, theirs: Uint8Array): Uint8Array {
  if (theirs.length !== KEY_BYTES) throw new NoiseError('key');
  try {
    return x25519.getSharedSecret(own.secretKey, theirs);
  } catch {
    throw new NoiseError('key');
  }
}

/** `SymmetricState` of Noise §5.2. */
class SymmetricState {
  private chainingKey: Uint8Array;
  private hash: Uint8Array;
  private cipher: CipherState | null = null;

  constructor(prologue: Uint8Array) {
    // The name has exactly 32 bytes, so it is the first hash as it is.
    this.hash = new TextEncoder().encode(PROTOCOL_NAME);
    this.chainingKey = Uint8Array.from(this.hash);
    this.mixHash(prologue);
  }

  mixHash(data: Uint8Array): void {
    this.hash = sha256.create().update(this.hash).update(data).digest();
  }

  mixKey(secret: Uint8Array): void {
    const out = hkdf(sha256, secret, this.chainingKey, NONE, 64);
    this.chainingKey.fill(0);
    this.chainingKey = out.slice(0, 32);
    this.cipher?.wipe();
    this.cipher = new CipherState(out.subarray(32, 64));
    out.fill(0);
    secret.fill(0);
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    if (!this.cipher) throw new NoiseError('state');
    const bytes = this.cipher.encrypt(plaintext, this.hash);
    this.mixHash(bytes);
    return bytes;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    if (!this.cipher) throw new NoiseError('state');
    const bytes = this.cipher.decrypt(ciphertext, this.hash);
    this.mixHash(ciphertext);
    return bytes;
  }

  /** The first key belongs to the direction of the one who started. */
  split(initiator: boolean): Transport {
    const out = hkdf(sha256, NONE, this.chainingKey, NONE, 64);
    const first = new CipherState(out.subarray(0, 32));
    const second = new CipherState(out.subarray(32, 64));
    out.fill(0);
    const hash = Uint8Array.from(this.hash);
    this.wipe();
    return initiator ? new Transport(first, second, hash) : new Transport(second, first, hash);
  }

  wipe(): void {
    this.chainingKey.fill(0);
    this.cipher?.wipe();
    this.cipher = null;
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  if (bytes.length > MAX_MESSAGE) throw new NoiseError('size');
  return bytes;
}

export interface HandshakeOptions {
  /** Both sides must name the same one. */
  prologue: Uint8Array;
  staticKey: KeyPair;
  random: RandomBytes;
}

/** Runs one step at a time. A step out of order or after a failure throws. */
abstract class Handshake {
  protected readonly symmetric: SymmetricState;
  protected readonly ephemeral: KeyPair;
  private step = 0;

  constructor(protected readonly options: HandshakeOptions) {
    this.symmetric = new SymmetricState(options.prologue);
    this.ephemeral = newKeyPair(options.random);
  }

  protected run<T>(expected: number, work: () => T): T {
    if (this.step !== expected) {
      this.wipe();
      throw new NoiseError('state');
    }
    this.step = -1;
    try {
      const result = work();
      this.step = expected + 1;
      return result;
    } catch (error) {
      this.wipe();
      throw error instanceof NoiseError ? error : new NoiseError('message');
    }
  }

  wipe(): void {
    this.step = -1;
    this.symmetric.wipe();
    this.ephemeral.secretKey.fill(0);
  }
}

/** The device, which knows the key of the Core from the code. */
export class Initiator extends Handshake {
  constructor(
    options: HandshakeOptions,
    private readonly remote: Uint8Array,
  ) {
    super(options);
    if (remote.length !== KEY_BYTES) throw new NoiseError('key');
    this.symmetric.mixHash(remote);
  }

  /** Message 1 has no forward secrecy: put nothing secret in its payload. */
  write(payload: Uint8Array = NONE): Uint8Array {
    return this.run(0, () => {
      const { staticKey } = this.options;
      this.symmetric.mixHash(this.ephemeral.publicKey);
      this.symmetric.mixKey(dh(this.ephemeral, this.remote));
      const sealed = this.symmetric.encryptAndHash(staticKey.publicKey);
      this.symmetric.mixKey(dh(staticKey, this.remote));
      return concat(this.ephemeral.publicKey, sealed, this.symmetric.encryptAndHash(payload));
    });
  }

  read(message: Uint8Array): { payload: Uint8Array; transport: Transport } {
    return this.run(1, () => {
      if (message.length < KEY_BYTES + TAG_BYTES || message.length > MAX_MESSAGE)
        throw new NoiseError('size');
      const theirs = message.slice(0, KEY_BYTES);
      this.symmetric.mixHash(theirs);
      this.symmetric.mixKey(dh(this.ephemeral, theirs));
      this.symmetric.mixKey(dh(this.options.staticKey, theirs));
      const payload = this.symmetric.decryptAndHash(message.subarray(KEY_BYTES));
      this.ephemeral.secretKey.fill(0);
      return { payload, transport: this.symmetric.split(true) };
    });
  }
}

/** The Core. */
export class Responder extends Handshake {
  private remote: { ephemeral: Uint8Array; staticKey: Uint8Array } | null = null;

  constructor(options: HandshakeOptions) {
    super(options);
    this.symmetric.mixHash(options.staticKey.publicKey);
  }

  /** The key is proved. Whose it is, and whether it may go on, is for the caller. */
  read(message: Uint8Array): { payload: Uint8Array; remotePublicKey: Uint8Array } {
    return this.run(0, () => {
      const sealedEnd = KEY_BYTES + KEY_BYTES + TAG_BYTES;
      if (message.length < sealedEnd + TAG_BYTES || message.length > MAX_MESSAGE)
        throw new NoiseError('size');
      const { staticKey } = this.options;
      const ephemeral = message.slice(0, KEY_BYTES);
      this.symmetric.mixHash(ephemeral);
      this.symmetric.mixKey(dh(staticKey, ephemeral));
      const theirs = this.symmetric.decryptAndHash(message.subarray(KEY_BYTES, sealedEnd));
      this.symmetric.mixKey(dh(staticKey, theirs));
      const payload = this.symmetric.decryptAndHash(message.subarray(sealedEnd));
      this.remote = { ephemeral, staticKey: theirs };
      return { payload, remotePublicKey: Uint8Array.from(theirs) };
    });
  }

  write(payload: Uint8Array = NONE): { message: Uint8Array; transport: Transport } {
    return this.run(1, () => {
      if (!this.remote) throw new NoiseError('state');
      this.symmetric.mixHash(this.ephemeral.publicKey);
      this.symmetric.mixKey(dh(this.ephemeral, this.remote.ephemeral));
      this.symmetric.mixKey(dh(this.ephemeral, this.remote.staticKey));
      const message = concat(this.ephemeral.publicKey, this.symmetric.encryptAndHash(payload));
      this.ephemeral.secretKey.fill(0);
      return { message, transport: this.symmetric.split(false) };
    });
  }
}
