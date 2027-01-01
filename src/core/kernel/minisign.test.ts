import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyMinisign } from './minisign';

/** The vectors of the documentation of `minisign-verify`: the file is `test`. */
const KEY = 'RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3';
const FILE = Buffer.from('test');
const LEGACY = `untrusted comment: signature from minisign secret key
RWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi+dP9eKL8OC351vwIasSSbXxwA=
trusted comment: timestamp:1555779966\tfile:test
QtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA==
`;
const HASHED = `untrusted comment: signature from minisign secret key
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=
trusted comment: timestamp:1556193335\tfile:test
y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==
`;

describe('minisign (R4475)', () => {
  it('accepts the published signature', () => {
    const trustedComment = 'timestamp:1556193335\tfile:test';
    expect(verifyMinisign(FILE, HASHED, KEY)).toEqual({ trustedComment });
    expect(verifyMinisign(FILE, HASHED.replaceAll('\n', '\r\n').trimEnd(), KEY)).toBeDefined();
  });

  it.each([
    ['the old kind, which signs the file', FILE, LEGACY, KEY],
    ['another file', Buffer.from('Test'), HASHED, KEY],
    ['a changed trusted comment', FILE, HASHED.replace('1556193335', '1556193336'), KEY],
    ['a changed signature', FILE, HASHED.replace('559r3g7V', '559r3g7W'), KEY],
    ['a second signature of another file', FILE, mixed(), KEY],
    ['the hash passed off as the file', hash(FILE), HASHED.replace('RUQf6', 'RWQf6'), KEY],
    ['another key with the same id', FILE, HASHED, sameId()],
    ['another key id', FILE, HASHED, KEY.replace('RWQf6', 'RWQf7')],
    ['no trusted comment', FILE, HASHED.replace('trusted comment: timestamp', 'timestamp'), KEY],
    ['a line too many', FILE, HASHED + 'more\n', KEY],
    ['a space in the Base64', FILE, HASHED.replace('559r3g7V', '559r 3g7V'), KEY],
    ['a short key', FILE, HASHED, KEY.slice(0, -4)],
    ['nothing', FILE, '', ''],
  ])('refuses %s', (_, data, signature, key) => {
    expect(verifyMinisign(data, signature, key)).toBeUndefined();
  });

  it('accepts a key pair of our own', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    const id = Buffer.from('12345678');
    const own = sign(null, hash(FILE), privateKey);
    const global = sign(null, Buffer.concat([own, Buffer.from('version:1')]), privateKey);
    const text = [
      'untrusted comment: any',
      Buffer.concat([Buffer.from('ED'), id, own]).toString('base64'),
      'trusted comment: version:1',
      global.toString('base64'),
    ].join('\n');
    const key = Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64');
    expect(verifyMinisign(FILE, text, key)).toEqual({ trustedComment: 'version:1' });
  });
});

function hash(data: Buffer) {
  return createHash('blake2b512').update(data).digest();
}

function mixed() {
  const [a, b, c] = HASHED.split('\n');
  return [a, b, c, LEGACY.split('\n')[3]].join('\n');
}

function sameId() {
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
  const key = Buffer.from(KEY, 'base64');
  return Buffer.concat([key.subarray(0, 10), other.subarray(-32)]).toString('base64');
}
