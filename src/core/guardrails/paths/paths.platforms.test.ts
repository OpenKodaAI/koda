import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtInDenylist } from './denylist';
import { checkScope, realpathAll, resolvePath, type Access } from './resolve';
import type { ScopeRoots } from './scope';

/**
 * L09 §5.9 steps 1–3 with the Windows and macOS path rules, run on every CI host: the realpath is
 * injected (a fake file system), so Linux CI exercises the `win32` branch and macOS's symlinked
 * ancestors without either OS.
 */

const errorCode = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
};

const enoent = () => Object.assign(new Error('missing'), { code: 'ENOENT' });

/**
 * A case-insensitive Windows file system holding `existing` (canonical long names); `aliases`
 * maps 8.3 short names to their long component.
 */
function fakeWindowsFs(existing: readonly string[], aliases: Record<string, string>) {
  return (path: string): string => {
    const parts = win32
      .normalize(path)
      .split('\\')
      .filter((part) => part.length > 0)
      .map((part) => aliases[part.toLowerCase()] ?? part);
    const candidate = parts.length === 1 ? `${parts[0] ?? ''}\\` : parts.join('\\');
    const found = existing.find((e) => e.toLowerCase() === candidate.toLowerCase());
    if (found === undefined) throw enoent();
    return found;
  };
}

describe('path checks with Windows rules (L09 §5.9, AC 11)', () => {
  const LONG = 'C:\\Users\\runneradmin';
  const SHORT = 'C:\\Users\\RUNNER~1';
  const realpath = fakeWindowsFs(
    [
      'C:\\',
      'C:\\Users',
      LONG,
      `${LONG}\\.ssh`,
      `${LONG}\\.ssh\\id_ed25519`,
      `${LONG}\\AppData`,
      `${LONG}\\AppData\\Roaming`,
      `${LONG}\\Koda`,
      `${LONG}\\Koda\\agents`,
      `${LONG}\\Koda\\agents\\ada`,
    ],
    { 'runner~1': 'runneradmin' },
  );
  const out = realpathAll([`${SHORT}\\Koda\\agents\\ada`], { flavour: 'win32', realpath });
  // `homedir()` and the data directory may name the home by its short name.
  const scope: ScopeRoots = {
    read: out,
    write: out,
    denylist: realpathAll(builtInDenylist(SHORT, 'win32', `${SHORT}\\AppData\\Roaming\\Koda`), {
      flavour: 'win32',
      realpath,
    }),
    cwd: out[0] ?? '',
    caseInsensitive: true,
  };
  const resolve = (text: string) =>
    resolvePath(text, { cwd: `${LONG}\\Koda\\agents\\ada`, flavour: 'win32', realpath });
  const verdict = (text: string, access: Access, enforceScope = true) =>
    errorCode(() => checkScope(resolve(text), scope, access, enforceScope));

  it('denylist entries that do not exist yet match through the realpath of their ancestors', () => {
    expect(scope.denylist).toContain('C:/Users/runneradmin/.vault-token');
    for (const text of [
      `${LONG}\\.vault-token`,
      `${SHORT}\\.vault-token`,
      'c:/USERS/runneradmin/.Vault-Token',
      `${LONG}\\.aws\\credentials`,
      `${LONG}\\AppData\\Roaming\\Microsoft\\Credentials\\blob`,
      `${LONG}\\AppData\\Roaming\\Koda\\koda.db`,
    ]) {
      for (const access of ['read', 'write'] as const) {
        expect(verdict(text, access, false), `${text} ${access}`).toBe('guardrail.denylisted_path');
      }
    }
  });

  it('existing credential files are denied whatever the case, separator or short name', () => {
    for (const text of [
      `${LONG}\\.ssh\\id_ed25519`,
      `${SHORT}\\.ssh\\id_ed25519`,
      'c:\\users\\RUNNERADMIN\\.SSH\\ID_ED25519',
      `${SHORT.replace(/\\/g, '/')}/.ssh`,
    ]) {
      expect(verdict(text, 'read', false), text).toBe('guardrail.denylisted_path');
    }
  });

  it('names Win32 would rewrite or reroute are refused before the comparison', () => {
    for (const text of [
      `${LONG}\\.vault-token.`,
      `${LONG}\\.vault-token `,
      `${LONG}\\.ssh.\\id_ed25519`,
      `${LONG}\\.ssh\\id_ed25519::$DATA`,
      `${LONG}\\Koda\\agents\\ada\\NUL`,
      '\\\\?\\C:\\Users\\runneradmin\\.ssh',
      '\\\\server\\share\\x',
      `${LONG}\\Koda\\agents\\ada\\..\\..\\..\\.ssh`,
    ]) {
      expect(
        errorCode(() => resolve(text)),
        text,
      ).toBe('guardrail.invalid_path');
    }
  });

  it('the denylist also matches the Win32 spelling of a path that skipped step 1', () => {
    for (const lexical of [
      'C:/Users/runneradmin/.ssh./id_ed25519',
      'C:/Users/runneradmin/.vault-token. .',
      'C:/Users/runneradmin/.AWS /credentials',
    ]) {
      expect(
        errorCode(() => checkScope(lexical, scope, 'write', false)),
        lexical,
      ).toBe('guardrail.denylisted_path');
    }
  });

  it('scope compares realpathed components case-insensitively, never by prefix', () => {
    expect(verdict('new\\file.txt', 'write')).toBeNull();
    expect(verdict('c:/users/RUNNER~1/koda/AGENTS/ada/x.txt', 'write')).toBeNull();
    expect(verdict(`${LONG}\\Koda\\agents\\adam\\x.txt`, 'write')).toBe('guardrail.outside_scope');
    expect(verdict(`${LONG}\\Koda\\x.txt`, 'read')).toBe('guardrail.outside_scope');
    expect(errorCode(() => resolve('D:\\Users\\runneradmin\\x'))).toBe('guardrail.invalid_path');
  });
});

describe('path checks with a symlinked ancestor (macOS `/home`, L09 §5.9)', () => {
  const links: Record<string, string> = { '/home': '/System/Volumes/Data/home' };
  const existing = new Set(['/', '/System/Volumes/Data/home', '/System/Volumes/Data/home/u']);
  const realpath = (path: string): string => {
    const mapped = Object.entries(links).reduce(
      (p, [from, to]) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p),
      path,
    );
    if (!existing.has(mapped)) throw enoent();
    return mapped;
  };

  it('a missing denylist entry and the argument that creates it resolve to the same path', () => {
    const denylist = realpathAll(['/home/u/.ssh', '/home/u/.vault-token'], {
      flavour: 'posix',
      realpath,
    });
    expect(denylist).toEqual([
      '/System/Volumes/Data/home/u/.ssh',
      '/System/Volumes/Data/home/u/.vault-token',
    ]);
    const scope: ScopeRoots = { read: [], write: [], denylist, cwd: '/', caseInsensitive: true };
    const abs = resolvePath('/home/u/.SSH/id', { cwd: '/', flavour: 'posix', realpath });
    expect(errorCode(() => checkScope(abs, scope, 'write', false))).toBe(
      'guardrail.denylisted_path',
    );
  });

  it('entries that cannot be resolved are kept as written', () => {
    expect(realpathAll(['relative/x', '/a/../b'], { flavour: 'posix', realpath })).toEqual([
      'relative/x',
      '/a/../b',
    ]);
  });
});
