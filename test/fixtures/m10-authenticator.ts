import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign as signWith,
  type KeyObject,
} from 'node:crypto';

/** An authenticator in software with real keys, written from WebAuthn and CTAP2 and not from the Core. */

type Value = number | string | Uint8Array | Map<number | string, Value>;
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
}
export function cbor(value: Value): Buffer {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const bytes = Buffer.from(value);
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  const parts = [...value].flatMap(([key, one]) => [cbor(key), cbor(one)]);
  return Buffer.concat([head(5, value.size), ...parts]);
}
const url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const raw = (text: string | undefined) => Buffer.from(text ?? '', 'base64url');
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest();

export type Algorithm = 'ES256' | 'EdDSA' | 'RS256';
function keysOf(algorithm: Algorithm): { secret: KeyObject; cose: Map<number, Value> } {
  if (algorithm === 'ES256') {
    const { privateKey: secret, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { x, y } = publicKey.export({ format: 'jwk' });
    const cose = new Map<number, Value>([[1, 2], [3, -7], [-1, 1], [-2, raw(x)], [-3, raw(y)]]); // prettier-ignore
    return { secret, cose };
  }
  if (algorithm === 'EdDSA') {
    const { privateKey: secret, publicKey } = generateKeyPairSync('ed25519');
    const { x } = publicKey.export({ format: 'jwk' });
    return { secret, cose: new Map<number, Value>([[1, 1], [3, -8], [-1, 6], [-2, raw(x)]]) }; // prettier-ignore
  }
  const { privateKey: secret, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { n, e } = publicKey.export({ format: 'jwk' });
  return { secret, cose: new Map<number, Value>([[1, 3], [3, -257], [-1, raw(n)], [-2, raw(e)]]) }; // prettier-ignore
}

/** What a test changes to play somebody else. */
export interface Lie {
  type?: string;
  origin?: string;
  rpId?: string;
  crossOrigin?: boolean;
  /** Bits that are cleared, and bits that are set, in the flags. */
  without?: number;
  with?: number;
  signCount?: number;
  /** After the data that the flags name. */
  tail?: Uint8Array;
}
export const FLAGS = { up: 0x01, uv: 0x04, be: 0x08, bs: 0x10, at: 0x40, ed: 0x80 } as const;

export function createAuthenticator(origin: string, algorithm: Algorithm = 'ES256') {
  const id = randomBytes(32);
  const { secret, cose } = keysOf(algorithm);
  const publicKey = cbor(cose);
  let count = 0;

  function client(type: string, challenge: string, lie: Lie): Buffer {
    const fields = {
      type: lie.type ?? type,
      challenge,
      origin: lie.origin ?? origin,
      crossOrigin: lie.crossOrigin ?? false,
    };
    return Buffer.from(JSON.stringify(fields));
  }
  function data(base: number, lie: Lie, attested: Uint8Array = Buffer.alloc(0)): Buffer {
    const tail = Buffer.alloc(5);
    tail.writeUInt8((base & ~(lie.without ?? 0)) | (lie.with ?? 0), 0);
    tail.writeUInt32BE(lie.signCount ?? count, 1);
    const rpId = lie.rpId ?? new URL(origin).hostname;
    return Buffer.concat([sha256(rpId), tail, attested, lie.tail ?? Buffer.alloc(0)]);
  }
  return {
    id,
    publicKey,
    /** `navigator.credentials.create` with `userVerification: 'required'`. */
    create(challenge: string, lie: Lie = {}) {
      const size = Buffer.from([id.length >> 8, id.length & 0xff]);
      const attested = Buffer.concat([Buffer.alloc(16), size, id, publicKey]);
      const authData = data(FLAGS.up | FLAGS.uv | FLAGS.at, lie, attested);
      const attestation = new Map<string, Value>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]); // prettier-ignore
      return {
        credentialId: url(id),
        publicKey: url(publicKey),
        clientDataJSON: url(client('webauthn.create', challenge, lie)),
        attestationObject: url(cbor(attestation)),
      };
    },
    /** `navigator.credentials.get`. Each use counts, as a key that is not synced does. */
    get(challenge: string, lie: Lie = {}) {
      count += 1;
      const clientData = client('webauthn.get', challenge, lie);
      const authenticatorData = data(FLAGS.up | FLAGS.uv, lie);
      const signed = Buffer.concat([authenticatorData, sha256(clientData)]);
      const signature = signWith(algorithm === 'EdDSA' ? null : 'sha256', signed, secret);
      return {
        credentialId: url(id),
        clientDataJSON: url(clientData),
        authenticatorData: url(authenticatorData),
        signature: url(signature),
      };
    },
  };
}
export type Authenticator = ReturnType<typeof createAuthenticator>;
