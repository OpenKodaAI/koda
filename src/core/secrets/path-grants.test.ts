import { lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../kernel/testing';
import { exactDropIdentity } from '@koda/contracts/host-bridge';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { FakeClock } from '../kernel/clock';
import { PATH_GRANT_TTL_MS, createPathGrants } from './path-grants';

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('path grants (L03 §5.8)', () => {
  const target = { path: '/home/ada/notes.md', kind: 'file' as const };

  it('revokes only the detached window before the same id can connect again', () => {
    const grants = createPathGrants({ clock: new FakeClock(), random: randomBytes });
    const [a = ''] = grants.grant([target], 'one');
    const [b = ''] = grants.grant([target], 'two');
    grants.revokeClient?.('one');
    expect(codeOf(() => grants.redeem(a, 'one'))).toBe('path.grant_invalid');
    expect(grants.redeem(b, 'two')).toEqual(target);
  });
  it('L03 AC 27: consumes a mismatched drop before an import can use the replacement', ({
    onTestFinished,
  }) => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const path = join(dir.path, 'dropped.txt');
    writeFileSync(path, 'before');
    const grants = createPathGrants({ clock: new FakeClock(), random: randomBytes });
    const original = exactDropIdentity(lstatSync(path, { bigint: true }));
    const identity = { ...original };
    const item = { path, kind: 'file' as const, identity };
    const [first = '', second = ''] = grants.grant([item, item], 'client-a');
    identity.ino = '4';
    expect(grants.redeem(first, 'client-a')).toEqual({
      path,
      kind: 'file',
      identity: original,
    });
    writeFileSync(path, 'different content');
    expect(codeOf(() => grants.redeem(second, 'client-a'))).toBe('path.grant_invalid');
    expect(codeOf(() => grants.redeem(second, 'client-a'))).toBe('path.grant_invalid');
  });

  it('L03 AC 27: a token is single-use', () => {
    const grants = createPathGrants({ clock: new FakeClock(), random: randomBytes });
    const [token = ''] = grants.grant([target], 'client-a');
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(grants.redeem(token, 'client-a')).toEqual(target);
    expect(codeOf(() => grants.redeem(token, 'client-a'))).toBe('path.grant_invalid');
  });

  it('L03 AC 27: a token is bound to its client (and survives a wrong-client attempt)', () => {
    const grants = createPathGrants({ clock: new FakeClock(), random: randomBytes });
    const [token = ''] = grants.grant([target], 'client-a');
    expect(codeOf(() => grants.redeem(token, 'client-b'))).toBe('path.grant_invalid');
    expect(grants.redeem(token, 'client-a')).toEqual(target);
  });

  it('L03 AC 27: a token is rejected after 10 minutes, and a path never granted cannot be redeemed', () => {
    const clock = new FakeClock();
    const grants = createPathGrants({ clock, random: randomBytes });
    const [token = ''] = grants.grant([target], 'client-a');
    clock.advance(PATH_GRANT_TTL_MS);
    expect(codeOf(() => grants.redeem(token, 'client-a'))).toBe('path.grant_invalid');
    expect(codeOf(() => grants.redeem('/home/ada/.ssh/id_ed25519', 'client-a'))).toBe(
      'path.grant_invalid',
    );
    expect(codeOf(() => grants.redeem('A'.repeat(22), 'client-a'))).toBe('path.grant_invalid');
  });
});
