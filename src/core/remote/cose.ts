import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { KodaError } from '../kernel';
import { readWholeMap } from './cbor';

/**
 * The public key of a credential (RFC 9053). Three algorithms: ES256 of phones, EdDSA, and RS256 of
 * Windows Hello. The key says which one, and a signature is checked with no other.
 */

const refused = () => new KodaError('remote.webauthn_invalid', { detail: 'key' });
/** What the app asks the browser for (`pubKeyCredParams`), the best one first. */
export const ALGORITHMS = [-7, -8, -257] as const;
const MIN_RSA_BYTES = 256;
const MAX_RSA_BYTES = 512;

export interface CredentialKey {
  verify(data: Uint8Array, signature: Uint8Array): boolean;
}

const url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

export function credentialKey(cose: Uint8Array): CredentialKey {
  const map = readWholeMap(cose);
  const bytes = (label: number, min: number, max = min): string => {
    const value = map.get(label);
    if (!(value instanceof Uint8Array) || value.length < min || value.length > max) throw refused();
    return url(value);
  };
  const is = (label: number, value: number) => map.get(label) === value;
  const key = (jwk: Record<string, string>): KeyObject => {
    try {
      return createPublicKey({ format: 'jwk', key: jwk });
    } catch {
      // Not a point of the curve, or no key at all.
      throw refused();
    }
  };
  if (is(1, 2) && is(3, -7) && is(-1, 1)) {
    const ec = key({ kty: 'EC', crv: 'P-256', x: bytes(-2, 32), y: bytes(-3, 32) });
    return { verify: (data, signature) => verify('sha256', data, ec, signature) };
  }
  if (is(1, 1) && is(3, -8) && is(-1, 6)) {
    const ed = key({ kty: 'OKP', crv: 'Ed25519', x: bytes(-2, 32) });
    return { verify: (data, signature) => verify(null, data, ed, signature) };
  }
  if (is(1, 3) && is(3, -257)) {
    // 65537 and nothing else: a small exponent makes a signature easy to forge.
    if (bytes(-2, 3) !== 'AQAB') throw refused();
    const rsa = key({ kty: 'RSA', n: bytes(-1, MIN_RSA_BYTES, MAX_RSA_BYTES), e: 'AQAB' });
    return { verify: (data, signature) => verify('sha256', data, rsa, signature) };
  }
  throw refused();
}
