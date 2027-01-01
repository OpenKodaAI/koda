import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeSshKey } from '../../../../test/fake-ssh';
import { lookupKnownHosts } from '.';

const [one, two, three] = [makeSshKey(), makeSshKey(), makeSshKey('rsa')];
const hashed = (name: string) => {
  const salt = Buffer.from('0123456789abcdefghij');
  return `|1|${salt.toString('base64')}|${createHmac('sha1', salt).update(name).digest('base64')}`;
};
const blobs = (text: string, host: Parameters<typeof lookupKnownHosts>[1]) =>
  lookupKnownHosts(text, host).map((key) => [
    key.type,
    key.blob.toString('base64'),
    ...(key.revoked ? ['revoked'] : []),
  ]);
const parts = (line: string) => line.split(' ');

describe('the keys in known_hosts (L24b §5.3 rule 3)', () => {
  const text = [
    '# a comment',
    `mini.test,192.0.2.7 ${one.publicKey} ana@laptop`,
    `[mini.test]:2222 ${two.publicKey}`,
    `${hashed('work-key')} ${three.publicKey}`,
    `*.lab.test,!old.lab.test ${one.publicKey}`,
    `@revoked * ${two.publicKey}`,
    `@cert-authority * ${three.publicKey}`,
    `broken ${'x'.repeat(10)}`,
    '',
  ].join('\n');

  it('finds a plain, a hashed and a pattern entry, with the port in the name', () => {
    expect(blobs(text, { name: 'MINI.test', port: 22 })).toEqual([
      parts(one.publicKey),
      [...parts(two.publicKey), 'revoked'],
    ]);
    expect(blobs(text, { name: 'mini.test', port: 2222 })[0]).toEqual(parts(two.publicKey));
    expect(blobs(text, { name: 'a.test', port: 2222, alias: 'work-key' })[0]).toEqual(
      parts(three.publicKey),
    );
    expect(blobs(text, { name: 'a.lab.test', port: 22 })[0]).toEqual(parts(one.publicKey));
  });

  it('R5561: counts the lines as an editor does, comments and empty ones too', () => {
    const lines = ['# mine', '', `mini.test ${one.publicKey}`, `@revoked * ${two.publicKey}`];
    const found = lookupKnownHosts(lines.join('\r\n'), { name: 'mini.test', port: 22 });
    expect(found.map(({ line, revoked }) => [line, revoked])).toEqual([
      [3, false],
      [4, true],
    ]);
  });

  it('knows nobody through a certificate authority, a left-out name or the bare name of a port', () => {
    const revoked = [[...parts(two.publicKey), 'revoked']];
    expect(blobs(text, { name: 'old.lab.test', port: 22 })).toEqual(revoked);
    expect(blobs(text, { name: 'mini.test', port: 2200 })).toEqual(revoked);
    expect(blobs(text, { name: 'work-key.test', port: 22 })).toEqual(revoked);
  });
});
