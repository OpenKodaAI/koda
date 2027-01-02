import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { project } from './m6-real';
import { refusal } from './m6-local';

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 1 and L28 §5.4 confine the %s checkout to a disposable home',
  async (format) => {
    const root = await mkdtemp(join(tmpdir(), 'koda-contract-git-'));
    try {
      const dirs = { home: join(root, 'home'), temp: join(root, 'temp') };
      await mkdir(dirs.home);
      await mkdir(dirs.temp);
      const home = await realpath(dirs.home);
      const { git, move } = await project(home, dirs.temp, format);
      expect((await git('rev-parse', 'HEAD')).trim()).toHaveLength(format === 'sha1' ? 40 : 64);
      expect(await git('remote')).toBe('');
      expect((await git('diff', '--name-only')).trim().split('\n')).toEqual([
        'discard.txt',
        'note.txt',
      ]);
      await expect(move()).rejects.toThrow('Unexpected checkout');
      const tree = join(home, 'Koda', 'worktrees', 'review');
      await git('worktree', 'add', '-b', 'review', tree, 'main');
      await move();
      expect(await readFile(join(dirs.temp, 'moved-checkout', 'note.txt'), 'utf8')).toBe(
        'initial\n',
      );
      expect(await readFile(join(home, 'contract-repo', 'note.txt'), 'utf8')).toBe('updated\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it('L28 §5.4 rejects absent Core routes in a headless refusal case', async () => {
  const expected = 'forge.unavailable';
  await refusal(Promise.reject(new KodaError(expected)), expected);
  await expect(refusal(Promise.reject(new KodaError('rpc.not_found')), expected)).rejects.toThrow();
  await expect(refusal(Promise.resolve({}), expected)).rejects.toThrow();
});
