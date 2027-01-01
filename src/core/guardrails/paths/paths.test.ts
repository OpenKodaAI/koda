import { linkSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { createLocalWorkspace, rootsGuard, type Workspace } from '../../workspace';
import { builtInDenylist } from './denylist';
import { checkScope, hostFlavour, realpathAll, resolvePath } from './resolve';
import type { ScopeRoots } from './scope';

const WINDOWS = process.platform === 'win32';
/**
 * Steps 4–6 are implemented once, by the file tools' `LocalWorkspace` (`workspace/local/
 * verified.ts`; adv-m3 guardrails #23): the acceptance criteria run against it, not against a
 * second implementation no tool used.
 */
/** Step 2 answers `/`-separated paths on Windows; `join` answers the host's separator. */
const slashes = (path: string) => path.replace(/\\/g, '/');

const asyncCode = async (p: Promise<unknown>): Promise<string | null> => {
  try {
    await p;
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
};

const errorCode = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
};

describe('path checks (L09 §5.9)', () => {
  let dir: { path: string; cleanup(): void };
  let home: string;
  let out: string;
  let scope: ScopeRoots;
  let counter = 0;
  /** The tool layer's workspace over the same roots and denylist. */
  const workspace = (): Workspace =>
    createLocalWorkspace({
      guard: rootsGuard({
        readRoots: [...scope.read],
        writeRoots: [...scope.write],
        denylist: [...scope.denylist],
        caseInsensitive: scope.caseInsensitive,
      }),
      clock: { now: () => 0 } as never,
      token: () => `t${++counter}`,
      trashDir: join(dir.path, 'trash'),
      sandbox: 'unavailable',
    });

  beforeEach(() => {
    dir = tempDir('koda-guardrails-');
    home = join(dir.path, 'home');
    out = join(home, 'Koda/agents/ada');
    mkdirSync(out, { recursive: true });
    mkdirSync(join(home, '.ssh'), { recursive: true });
    writeFileSync(join(home, '.ssh/id_ed25519'), 'secret');
    const data = join(home, '.config/Koda');
    mkdirSync(data, { recursive: true });
    scope = {
      read: [out],
      write: [out],
      denylist: realpathAll(builtInDenylist(home, WINDOWS ? 'win32' : 'linux', data)),
      cwd: out,
      caseInsensitive: process.platform !== 'linux',
    };
  });
  afterEach(() => dir.cleanup());

  const resolve = (text: string) => resolvePath(text, { cwd: out, flavour: hostFlavour() });

  it('L09 AC 11: a symlink in outputDir to ~/.ssh and the credential files are denied for read and write', () => {
    symlinkSync(join(home, '.ssh'), join(out, 'keys'));
    const viaLink = resolve('keys/id_ed25519');
    expect(viaLink).toBe(slashes(join(home, '.ssh/id_ed25519')));
    expect(errorCode(() => checkScope(viaLink, scope, 'read', false))).toBe(
      'guardrail.denylisted_path',
    );
    expect(errorCode(() => checkScope(viaLink, scope, 'write', false))).toBe(
      'guardrail.denylisted_path',
    );
    for (const rel of [
      '.vault-token',
      '.cargo/credentials.toml',
      '.zsh_history',
      '.config/git/credentials',
      '.config/Koda/koda.db',
    ]) {
      const abs = resolve(join(home, rel));
      for (const access of ['read', 'write'] as const) {
        expect(
          errorCode(() => checkScope(abs, scope, access, false)),
          `${rel} ${access}`,
        ).toBe('guardrail.denylisted_path');
      }
    }
  });

  it('L09 AC 11 (tool layer): the workspace refuses the linked key file for read and write', async () => {
    symlinkSync(join(home, '.ssh'), join(out, 'keys'));
    const ws = workspace();
    const viaLink = await ws.realpath(join(out, 'keys/id_ed25519'));
    expect(await asyncCode(ws.readFile(viaLink))).toBe('guardrail.denylisted_path');
    expect(await asyncCode(ws.writeFileAtomic(viaLink, Buffer.from('x'), {}))).toBe(
      'guardrail.denylisted_path',
    );
  });

  it('steps 1-2 reject NUL, overlong paths and .. and resolve a missing tail under the deepest ancestor', () => {
    expect(errorCode(() => resolve('a\0b'))).toBe('guardrail.invalid_path');
    expect(errorCode(() => resolve('a'.repeat(4_097)))).toBe('guardrail.invalid_path');
    expect(errorCode(() => resolve('../../.ssh/id_ed25519'))).toBe('guardrail.invalid_path');
    expect(resolve('new/dir/file.txt')).toBe(slashes(join(out, 'new/dir/file.txt')));
    const win = (text: string) =>
      errorCode(() => resolvePath(text, { cwd: 'C:/x', flavour: 'win32', realpath: (p) => p }));
    expect(win('\\\\?\\C:\\x')).toBe('guardrail.invalid_path');
    expect(win('C:\\x\\CON')).toBe('guardrail.invalid_path');
    expect(win('C:\\x\\a.txt:stream')).toBe('guardrail.invalid_path');
    expect(win('\\\\server\\share\\a')).toBe('guardrail.invalid_path');
  });

  it('step 3 compares component-wise, never by string prefix', () => {
    expect(errorCode(() => checkScope(`${out}x/file`, scope, 'write', true))).toBe(
      'guardrail.outside_scope',
    );
    expect(errorCode(() => checkScope(`${out}/file`, scope, 'write', true))).toBeNull();
  });

  it.skipIf(WINDOWS)(
    'L09 AC 12: replacing a parent directory with a symlink after the check never reads outside',
    async () => {
      const sub = join(out, 'sub');
      mkdirSync(sub);
      writeFileSync(join(sub, 'a.txt'), 'inside');
      const elsewhere = join(dir.path, 'elsewhere');
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, 'a.txt'), 'outside');
      const ws = workspace();
      const checked = await ws.realpath(join(out, 'sub/a.txt'));
      // The swap lands between the §5.9 steps 1–3 check and the open.
      renameSync(sub, join(out, 'sub-old'));
      symlinkSync(elsewhere, sub);
      // The handle's own path left the scope: refused (§5.9 step 4).
      expect(await asyncCode(ws.readFile(checked))).toMatch(
        /^guardrail\.(scope_race|outside_scope)$/,
      );
    },
  );

  it.skipIf(WINDOWS)(
    'L09 AC 13: writing a file with a second hard link outside scope leaves the outside link intact',
    async () => {
      const outside = join(dir.path, 'outside.txt');
      writeFileSync(outside, 'original');
      const inside = join(out, 'linked.txt');
      linkSync(outside, inside);
      await workspace().writeFileAtomic(inside, Buffer.from('replaced'), {});
      expect(readFileSync(inside, 'utf8')).toBe('replaced');
      expect(readFileSync(outside, 'utf8')).toBe('original');
    },
  );

  it.skipIf(WINDOWS)('step 4 refuses a symlink as the final component', async () => {
    writeFileSync(join(out, 'real.txt'), 'x');
    symlinkSync(join(out, 'real.txt'), join(out, 'alias.txt'));
    expect(await asyncCode(workspace().readFile(join(out, 'alias.txt')))).toMatch(/^guardrail\./);
  });
});
