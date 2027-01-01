import { type CipherState, MAX_MESSAGE, NoiseError, REKEY_AFTER, TAG_BYTES } from './cipher';

/** The first byte of the plaintext says whether the next message belongs to the same text. */
const LAST = 0;
const MORE = 1;
export const CHUNK_BYTES = MAX_MESSAGE - TAG_BYTES - 1;
/** The limit of one RPC message (L01). */
export const TEXT_BYTES = 4 * 1024 * 1024;

export interface TransportLimits {
  textBytes?: number;
  rekeyAfter?: number;
}

/** Both directions after the handshake. One failure ends both. */
export class Transport {
  private sent = 0;
  private received = 0;
  private parts: Uint8Array[] = [];
  private size = 0;
  private textBytes = TEXT_BYTES;
  private rekeyAfter = REKEY_AFTER;

  constructor(
    private readonly outgoing: CipherState,
    private readonly incoming: CipherState,
    /** Equal on both sides and in no other connection. The digits of a pairing come from it. */
    readonly handshakeHash: Uint8Array,
  ) {}

  /** For the tests of the two limits. */
  limit(limits: TransportLimits): this {
    this.textBytes = limits.textBytes ?? this.textBytes;
    this.rekeyAfter = limits.rekeyAfter ?? this.rekeyAfter;
    return this;
  }

  /** The messages that carry one text, in order. */
  send(text: Uint8Array): Uint8Array[] {
    if (text.length > this.textBytes) throw new NoiseError('size');
    const messages: Uint8Array[] = [];
    let at = 0;
    do {
      const chunk = text.subarray(at, at + CHUNK_BYTES);
      at += chunk.length;
      const plain = new Uint8Array(chunk.length + 1);
      plain[0] = at < text.length ? MORE : LAST;
      plain.set(chunk, 1);
      messages.push(this.seal(plain));
    } while (at < text.length);
    return messages;
  }

  /** The text, or `null` while messages of it are missing. */
  receive(message: Uint8Array): Uint8Array | null {
    const plain = this.open(message);
    const flag = plain[0];
    this.size += plain.length - 1;
    if (plain.length === 0 || (flag !== LAST && flag !== MORE)) throw this.fail('message');
    if (this.size > this.textBytes) throw this.fail('size');
    // Only the last one may be short, or a peer could hold a text open with empty parts.
    if (flag === MORE && plain.length !== CHUNK_BYTES + 1) throw this.fail('message');
    this.parts.push(plain.subarray(1));
    if (flag === MORE) return null;
    const text = new Uint8Array(this.size);
    let at = 0;
    for (const part of this.parts) {
      text.set(part, at);
      at += part.length;
    }
    this.parts = [];
    this.size = 0;
    return text;
  }

  wipe(): void {
    this.outgoing.wipe();
    this.incoming.wipe();
    this.parts = [];
    this.size = 0;
  }

  /** One Noise message without the flag, for the published vectors. */
  seal(plaintext: Uint8Array): Uint8Array {
    const bytes = this.outgoing.encrypt(plaintext);
    this.sent += 1;
    if (this.sent % this.rekeyAfter === 0) this.outgoing.rekey();
    return bytes;
  }

  open(ciphertext: Uint8Array): Uint8Array {
    try {
      const bytes = this.incoming.decrypt(ciphertext);
      this.received += 1;
      if (this.received % this.rekeyAfter === 0) this.incoming.rekey();
      return bytes;
    } catch (error) {
      this.wipe();
      throw error;
    }
  }

  private fail(reason: NoiseError['reason']): NoiseError {
    this.wipe();
    return new NoiseError(reason);
  }
}
