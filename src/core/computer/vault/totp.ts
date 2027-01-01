import { createHmac } from 'node:crypto';
import { KodaError } from '../../kernel';

const STEP_SECONDS = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 without padding. People copy a seed with spaces and in lower case. */
export function decodeSeed(seed: string): Buffer {
  const text = seed
    .replace(/[\s-]+/g, '')
    .replace(/=+$/, '')
    .toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const letter of text) {
    const index = BASE32.indexOf(letter);
    // The seed is a secret, so the error does not repeat it.
    if (index < 0)
      throw new KodaError('tool.invalid_input', {
        detail: 'The code seed of this entry is not valid.',
      });
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits < 8) continue;
    bits -= 8;
    bytes.push((value >> bits) & 0xff);
  }
  if (bytes.length === 0)
    throw new KodaError('tool.invalid_input', { detail: 'The code seed of this entry is empty.' });
  return Buffer.from(bytes);
}

/** The one-time code of RFC 6238 with SHA-1, 30 seconds and 6 digits (L23 §5.9). */
export function totp(seed: string, at: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1_000 / STEP_SECONDS)));
  const hash = createHmac('sha1', decodeSeed(seed)).update(counter).digest();
  const offset = (hash.at(-1) ?? 0) & 0x0f;
  const number = hash.readUInt32BE(offset) & 0x7f_ff_ff_ff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}
