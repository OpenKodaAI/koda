import { expect, it } from 'vitest';
import type { HostDetailView } from '@/services';
import { isWarning, keyMode, type KeyMode } from './key-mode';

type Check = NonNullable<HostDetailView['keyCheck']>;
const shownKey = { alg: 'ssh-ed25519', sha256: 'SHA256:now' };
const other = { alg: 'ssh-ed25519', sha256: 'SHA256:before' };

it.each<[KeyMode, Check, boolean]>([
  ['new', { verdict: 'unknown' }, false],
  ['known', { verdict: 'unknown', against: { ...shownKey, from: 'import' } }, false],
  ['other', { verdict: 'unknown', against: { ...other, from: 'import' } }, true],
  ['changed', { verdict: 'changed', against: { ...other, from: 'known_hosts' } }, true],
  ['revoked', { verdict: 'revoked', against: { ...shownKey, from: 'known_hosts' } }, false],
  ['match', { verdict: 'match', against: { ...shownKey, from: 'koda' } }, false],
])('R5561: the question is "%s" when the Core says so', (mode, keyCheck, warns) => {
  expect(keyMode({ shownKey, keyCheck })).toBe(mode);
  expect(isWarning(mode)).toBe(warns);
});

it('R5561: without a key or a check there is no question to answer', () => {
  expect(keyMode({})).toBe('unseen');
  expect(keyMode({ shownKey })).toBe('unseen');
});
