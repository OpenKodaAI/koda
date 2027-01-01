import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';

/**
 * Checks a detached signature of minisign (R4475): Ed25519 over the BLAKE2b-512 hash of the file,
 * and a second signature over the first one with its trusted comment. The old kind, which signs the
 * file itself, is refused: with both allowed, the hash of a signed file would pass as a file.
 */
export interface MinisignResult {
  /** The comment that the signature covers, for example a time and a file name. */
  trustedComment: string;
}

/** DER of an Ed25519 public key, up to its 32 bytes. */
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const KEY_BYTES = 42;
const SIGNATURE_BYTES = 74;
const TRUSTED = 'trusted comment: ';

/** Strict Base64 of a known length. `Buffer.from` alone ignores what it does not know. */
function bytes(text: string | undefined, length: number): Buffer | undefined {
  const found = Buffer.from(text ?? '', 'base64');
  return found.length === length && found.toString('base64') === text ? found : undefined;
}

/** Undefined for anything but a valid signature of this key. It never throws. */
export function verifyMinisign(
  data: Buffer,
  signature: string,
  publicKey: string,
): MinisignResult | undefined {
  const key = bytes(publicKey, KEY_BYTES);
  const [, first, comment, second, ...rest] = signature.replace(/\r?\n$/, '').split(/\r?\n/);
  const head = bytes(first, SIGNATURE_BYTES);
  const global = bytes(second, 64);
  if (!key || !head || !global || !comment?.startsWith(TRUSTED) || rest.length > 0)
    return undefined;
  if (key.toString('latin1', 0, 2) !== 'Ed' || head.toString('latin1', 0, 2) !== 'ED')
    return undefined;
  if (!timingSafeEqual(key.subarray(2, 10), head.subarray(2, 10))) return undefined;
  const signer = createPublicKey({
    key: Buffer.concat([SPKI, key.subarray(10)]),
    format: 'der',
    type: 'spki',
  });
  const own = head.subarray(10);
  const trustedComment = comment.slice(TRUSTED.length);
  const valid =
    verify(null, createHash('blake2b512').update(data).digest(), signer, own) &&
    verify(null, Buffer.concat([own, Buffer.from(trustedComment)]), signer, global);
  return valid ? { trustedComment } : undefined;
}
