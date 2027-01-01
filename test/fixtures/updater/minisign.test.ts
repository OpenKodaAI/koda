import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { verifyMinisign as ofTheCore } from '../../../src/core/kernel/minisign';
import { verifyMinisign } from '../../../src/main/updates/minisign';
import { releaseKey } from './feeds';

/** Main cannot import the check of the Core, so each has one, and this holds them together. */
it('L29 §5.5: main checks a signature as the Core does', () => {
  const key = releaseKey();
  const file = Buffer.from('test');
  const digest = createHash('blake2b512').update(file).digest();
  const good = key.sign(file, 'koda 1.5.0 x64 a');
  const other = releaseKey();
  for (const [text, own] of [
    [good, key.publicKey],
    [good.replaceAll('\n', '\r\n'), key.publicKey],
    [good, other.publicKey],
    [good.replace('1.5.0', '1.5.1'), key.publicKey],
    [key.sign(Buffer.from('Test'), 'koda 1.5.0 x64 a'), key.publicKey],
    [`${good}more\n`, key.publicKey],
    ['', ''],
  ] as const)
    expect(verifyMinisign(digest, text, own)).toBe(ofTheCore(file, text, own)?.trustedComment);
  expect(verifyMinisign(digest, good, key.publicKey)).toBe('koda 1.5.0 x64 a');
});
