import { describe, expect, it } from 'vitest';
import { scopeGuard } from './runner-tools';

/** adv-m3 tools #21: the run's scope guard folds case on macOS and Windows. */
describe('the run scope guard (adv-m3 tools #21)', () => {
  const roots = {
    readRoots: ['/Users/a/proj'],
    writeRoots: ['/Users/a/proj'],
    denylist: ['/Users/a/proj/.secrets'],
  };

  it.each(['darwin', 'win32'])(
    '%s: a denylisted path in another case is still denied',
    (platform) => {
      expect(scopeGuard(roots, platform)('/Users/a/proj/.SECRETS/key', 'read')).not.toBe('ok');
      expect(scopeGuard(roots, platform)('/users/A/PROJ/src/x.ts', 'read')).toBe('ok');
    },
  );

  it('linux: case is significant', () => {
    expect(scopeGuard(roots, 'linux')('/Users/a/proj/.secrets/key', 'read')).not.toBe('ok');
    expect(scopeGuard(roots, 'linux')('/Users/a/proj/.SECRETS/key', 'read')).toBe('ok');
  });
});
