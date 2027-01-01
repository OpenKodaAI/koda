import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FLAGS,
  cbor,
  createAuthenticator,
  type Lie,
} from '../../../test/fixtures/m10-authenticator';
import { readCbor, readWholeMap } from './cbor';
import { credentialKey } from './cose';
import { checkAssertion, readRegistration } from './webauthn';

const origin = 'https://koda.example';
const challenge = randomBytes(32).toString('base64url');
const invalid = expect.objectContaining({ code: 'remote.webauthn_invalid' }) as Error;
const url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const hex = (text: string) => Uint8Array.from(Buffer.from(text.replaceAll(' ', ''), 'hex'));

describe('a credential', () => {
  it.each(['ES256', 'EdDSA', 'RS256'] as const)('%s registers and signs', (algorithm) => {
    const authenticator = createAuthenticator(origin, algorithm);
    const credential = readRegistration(authenticator.create(challenge), { origin, challenge });
    expect(Buffer.from(credential.id)).toEqual(authenticator.id);
    expect(checkAssertion(authenticator.get(challenge), credential, { origin, challenge })).toBe(1);
  });

  const lies: [string, Lie][] = [
    ['another type', { type: 'webauthn.payment' }],
    ['another origin', { origin: 'https://koda.example:444' }],
    ['the page of somebody else around it', { crossOrigin: true }],
    ['another relying party', { rpId: 'example' }],
    ['nobody there', { without: FLAGS.up }],
    ['nobody recognised', { without: FLAGS.uv }],
    ['a backup of what cannot be backed up', { with: FLAGS.bs }],
    ['bytes after the end', { tail: Buffer.from([0]) }],
    ['extensions that are not there', { with: FLAGS.ed }],
  ];
  it.each(lies)('is refused with %s', (_name, lie) => {
    const authenticator = createAuthenticator(origin);
    const expected = { origin, challenge };
    expect(() => readRegistration(authenticator.create(challenge, lie), expected)).toThrow(invalid);
    const good = readRegistration(authenticator.create(challenge), expected);
    expect(() => checkAssertion(authenticator.get(challenge, lie), good, expected)).toThrow(
      invalid,
    );
  });

  it('is refused for another challenge, another credential and a changed signature', () => {
    const authenticator = createAuthenticator(origin);
    const expected = { origin, challenge };
    const other = { origin, challenge: randomBytes(32).toString('base64url') };
    expect(() => readRegistration(authenticator.create(challenge), other)).toThrow(invalid);
    const good = readRegistration(authenticator.create(challenge), expected);
    expect(() => checkAssertion(authenticator.get(challenge), good, other)).toThrow(invalid);
    const twin = createAuthenticator(origin);
    expect(() => checkAssertion(twin.get(challenge), good, expected)).toThrow(invalid);
    // The id of the right one and the key of the wrong one.
    const forged = { ...twin.get(challenge), credentialId: url(authenticator.id) };
    expect(() => checkAssertion(forged, good, expected)).toThrow(invalid);
    const { signature, ...rest } = authenticator.get(challenge);
    for (const text of ['AA', signature.slice(0, 20), url(Buffer.alloc(70))])
      expect(() => checkAssertion({ ...rest, signature: text }, good, expected)).toThrow(invalid);
  });

  it('counts up, or never counts', () => {
    const authenticator = createAuthenticator(origin);
    const expected = { origin, challenge };
    const base = readRegistration(authenticator.create(challenge), expected);
    const at = (stored: number, signCount: number) => () =>
      checkAssertion(
        authenticator.get(challenge, { signCount }),
        { ...base, signCount: stored },
        expected,
      );
    expect(at(0, 0)()).toBe(0);
    expect(at(4, 5)()).toBe(5);
    for (const [stored, next] of [[5, 5], [5, 4], [5, 0]] as const) expect(at(stored, next)).toThrow(invalid); // prettier-ignore
  });

  it('says one key in both places', () => {
    const input = createAuthenticator(origin).create(challenge);
    const other = createAuthenticator(origin).create(challenge);
    for (const lie of [{ publicKey: other.publicKey }, { credentialId: other.credentialId }])
      expect(() => readRegistration({ ...input, ...lie }, { origin, challenge })).toThrow(invalid);
  });
});

describe('the bytes of a stranger', () => {
  it.each([
    ['an open length', 'bf ff'],
    ['a tag', 'c0 00'],
    ['a fraction', 'f9 3c00'],
    ['undefined', 'f7'],
    ['a number of eight bytes', '1b 0000000000000001'],
    ['more bytes than there are', '5a ffffffff 00'],
    ['more pairs than there are', 'ba ffffffff'],
    ['a key twice', 'a2 01 01 01 02'],
    ['a list as a key', 'a1 80 01'],
    ['text that is no text', '62 c328'],
    ['nothing', ''],
    ['lists without an end', '81'.repeat(5_000)],
    ['too many values', `99 0100 ${'00'.repeat(256)}`],
  ])('CBOR with %s is refused', (_name, bytes) => {
    expect(() => readCbor(hex(bytes))).toThrow(invalid);
  });
  it('reads what an authenticator writes and refuses what follows it', () => {
    const map = readWholeMap(hex('a3 01 20 61 61 f5 02 82 f4 f6'));
    expect([...map]).toEqual([
      [1, -1],
      ['a', true],
      [2, [false, null]],
    ]);
    expect(() => readWholeMap(hex('a0 00'))).toThrow(invalid);
    expect(() => readWholeMap(hex('01'))).toThrow(invalid);
  });

  const point = Buffer.alloc(32, 7);
  it.each([
    [
      'a point that is not on the curve',
      [
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, point],
        [-3, point],
      ],
    ],
    [
      'a short coordinate',
      [
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, point.subarray(1)],
        [-3, point],
      ],
    ],
    [
      'another algorithm for the key',
      [
        [1, 2],
        [3, -257],
        [-1, 1],
        [-2, point],
        [-3, point],
      ],
    ],
    [
      'another curve',
      [
        [1, 2],
        [3, -7],
        [-1, 2],
        [-2, point],
        [-3, point],
      ],
    ],
    [
      'a short RSA key',
      [
        [1, 3],
        [3, -257],
        [-1, Buffer.alloc(128, 255)],
        [-2, hex('010001')],
      ],
    ],
    [
      'a small exponent',
      [
        [1, 3],
        [3, -257],
        [-1, Buffer.alloc(256, 255)],
        [-2, hex('000003')],
      ],
    ],
    [
      'a secret key',
      [
        [1, 4],
        [3, 5],
        [-1, point],
      ],
    ],
  ] as [string, [number, number | Uint8Array][]][])('refuses a key with %s', (_name, entries) => {
    // prettier-ignore
    expect(() => credentialKey(cbor(new Map(entries)))).toThrow(invalid);
  });
});
