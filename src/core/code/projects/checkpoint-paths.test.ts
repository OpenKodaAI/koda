import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readlink, rm, symlink, utimes } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { KodaError } from '../../kernel';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { checkpointCheckout } from './checkpoints.testing';

function checkout(format: 'sha1' | 'sha256') {
  const t = migratedTestDb();
  return checkpointCheckout(t, seedToolRun(t), format);
}

const posix = process.platform !== 'win32';
const identity = ['-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid'];
const commit = (dir: string) =>
  execFileSync('git', ['-C', dir, ...identity, 'commit', '-q', '--allow-empty', '-m', 'nested']);
function nested(dir: string) {
  execFileSync('git', ['init', '-q', dir]);
  commit(dir);
}
const conflict = async (action: Promise<unknown>) => {
  const error = await action.then(
    () => undefined,
    (e: KodaError) => e,
  );
  expect(error).toMatchObject({ code: 'rewind.conflict' });
  const { digest, paths } = error?.messageRef.params ?? {};
  return { digest: String(digest), paths: String(paths).split('\n') };
};
const missing = { code: 'ENOENT' };

describe('L06 §5.13 / R4054: what a checkpoint can capture', () => {
  it('leaves a nested repository out, and protects its files if the run removes its .git', async () => {
    const { path, write, read, capture } = await checkout('sha1');
    nested(path('vendor'));
    await write('vendor/lib.txt', 'there before the run');
    const { restore, paths, start, end } = await capture(async () => {
      await rm(path('vendor/.git'), { recursive: true });
      await write('a.md', 'changed');
      nested(path('scaffold'));
      await write('scaffold/app.ts', 'cloned by the run');
    });
    expect(start.skipped).toEqual([{ path: 'vendor/', size: null }]);
    expect(end.skipped).toEqual([{ path: 'scaffold/', size: null }]);
    expect(paths).toEqual(['a.md', 'vendor/lib.txt']);
    expect(await restore()).toEqual(['a.md']);
    expect(await read('vendor/lib.txt')).toBe('there before the run');
    expect(await read('scaffold/app.ts')).toBe('cloned by the run');
  });
  it.runIf(posix).each(['notes: draft.txt', '-scratch.txt', 'a\\b.txt', 'tab\there.txt'])(
    'captures and restores an untracked file named %j',
    async (name) => {
      const { write, read, capture } = await checkout('sha1');
      await write(name, 'user');
      const { start, restore } = await capture(() => write(name, 'agent'));
      expect(start.skipped).toEqual([]);
      expect(await restore()).toEqual([name]);
      expect(await read(name)).toBe('user');
    },
  );
  it.runIf(posix)(
    'R4058: leaves files it cannot read out, and still captures the others',
    async ({ skip }) => {
      const { write, read, path, capture } = await checkout('sha1');
      await write('secret.key', 'root');
      await write('note.txt', 'user');
      await chmod(path('secret.key'), 0);
      const readable = await read('secret.key').then(Boolean, () => false);
      skip(readable, 'root reads every file, whatever its mode');
      const { start, end, paths, restore } = await capture(async () => {
        await write('note.txt', 'agent');
        await write('a.md', 'agent');
        await chmod(path('a.md'), 0);
      });
      expect(start.skipped).toEqual([{ path: 'secret.key', size: 4 }]);
      expect(end.skipped).toEqual([
        { path: 'a.md', size: 5 },
        { path: 'secret.key', size: 4 },
      ]);
      expect(paths).toEqual(['note.txt']);
      expect(await restore()).toEqual(['note.txt']);
      expect(await read('note.txt')).toBe('user');
    },
  );
  it('R4139: captures an edit of the same length made in the second of the last commit', async () => {
    const { write, path, start, git } = await checkout('sha1');
    // Git compares whole seconds and trusts an entry that is older than the index file itself.
    const second = new Date('2026-12-29T03:00:00Z');
    await git('config', 'core.trustctime', 'false');
    await utimes(path('a.md'), second, second);
    await git('add', '--renormalize', '--', 'a.md');
    await git('update-index', '--refresh');
    await utimes(path('.git/index'), second, second);
    await write('a.md', 'agent');
    await utimes(path('a.md'), second, second);
    const { treeSha } = await start();
    expect(await git('show', `${treeSha}:a.md`)).toBe('agent');
  });
  it('R4058: a file that disappears during the capture does not fail the run', async () => {
    const { write, path, start, deps, git } = await checkout('sha1');
    await write('build.tmp', 'one moment');
    await write('kept.txt', 'user');
    const run = deps.git.run.bind(deps.git);
    let removed = 0;
    deps.git.run = async (invocation) => {
      if (invocation.argv.includes('--pathspec-from-file=-') && !removed++)
        await rm(path('build.tmp'));
      return run(invocation);
    };
    const { treeSha, skipped } = await start();
    expect(skipped).toEqual([]);
    const names = await git('ls-tree', '-r', '--name-only', treeSha);
    expect(String(names).trim().split('\n')).toEqual(['a.md', 'kept.txt']);
  });
});

describe('L06 AC 21 / L06 AC 22 / R4055: a range with something other than a plain file', () => {
  it.runIf(posix)('restores a link the run created, changed or replaced', async () => {
    const { path, write, capture, read } = await checkout('sha256');
    await write('plain.txt', 'plain');
    await symlink('a.md', path('kept.md'));
    const { restore } = await capture(async () => {
      await symlink('a.md', path('new.md'));
      await rm(path('kept.md'));
      await symlink('plain.txt', path('kept.md'));
      await rm(path('plain.txt'));
      await symlink('a.md', path('plain.txt'));
      await write('a.md', 'changed');
    });
    await rm(path('kept.md'));
    await symlink('elsewhere', path('kept.md'));
    const { digest, paths } = await conflict(restore());
    expect(paths).toEqual(['kept.md']);
    expect(await restore(digest)).toEqual(['a.md', 'kept.md', 'new.md', 'plain.txt']);
    expect(await read('a.md')).toBe('base\n');
    expect(await readlink(path('kept.md'))).toBe('a.md');
    expect(await read('plain.txt')).toBe('plain');
    await expect(readlink(path('new.md'))).rejects.toMatchObject(missing);
  });
  it('restores a file the run replaced with a directory, unless the user keeps work in it', async () => {
    const { path, write, capture, read } = await checkout('sha1');
    const { restore } = await capture(async () => {
      await rm(path('a.md'));
      await mkdir(path('a.md/deep'), { recursive: true });
      await write('a.md/deep/inner.txt', 'agent');
    });
    await write('a.md/mine.txt', 'user');
    const { digest, paths } = await conflict(restore());
    expect(paths).toEqual(['a.md']);
    expect(await restore(digest)).toEqual(['a.md/deep/inner.txt']);
    expect(await read('a.md/mine.txt')).toBe('user');
    await rm(path('a.md/mine.txt'));
    await mkdir(path('a.md/deep'));
    await write('a.md/deep/inner.txt', 'agent');
    expect(await restore()).toEqual(['a.md', 'a.md/deep/inner.txt']);
    expect(await read('a.md')).toBe('base\n');
  });
  it('restores a directory the run replaced with a file, unless the user put another in its place', async () => {
    const { path, write, capture, read } = await checkout('sha1');
    await mkdir(path('d'));
    await write('d/one.txt', 'one');
    await mkdir(path('e'));
    await write('e/two.txt', 'two');
    const { restore } = await capture(async () => {
      await rm(path('d'), { recursive: true });
      await write('d', 'now a file');
      await write('e/two.txt', 'changed');
    });
    await rm(path('e'), { recursive: true });
    await write('e', 'user');
    const { digest, paths } = await conflict(restore());
    expect(paths).toEqual(['e/two.txt']);
    expect(await restore(digest)).toEqual(['d', 'd/one.txt']);
    expect(await read('d/one.txt')).toBe('one');
    expect(await read('e')).toBe('user');
  });
  it.runIf(posix)(
    'never looks or writes through a link that took the place of a directory',
    async () => {
      const { path, write, capture, read } = await checkout('sha1');
      for (const dir of ['agent', 'user', 'other']) await mkdir(path(dir));
      for (const dir of ['agent', 'user', 'other']) await write(dir + '/file.txt', dir);
      const { restore } = await capture(async () => {
        await rm(path('agent'), { recursive: true });
        await symlink('other', path('agent'));
        await write('user/file.txt', 'changed');
      });
      await rm(path('user'), { recursive: true });
      await symlink('other', path('user'));
      const { digest, paths } = await conflict(restore());
      expect(paths).toEqual(['user/file.txt']);
      expect(await restore(digest)).toEqual(['agent', 'agent/file.txt']);
      expect(await read('agent/file.txt')).toBe('agent');
      expect(await read('other/file.txt')).toBe('other');
      expect(await readlink(path('user'))).toBe('other');
    },
  );
  it('leaves a submodule where the run put it and restores the rest', async () => {
    const { path, write, capture, read, git } = await checkout('sha1');
    nested(path('sub'));
    await git('add', '--', 'sub');
    await git('commit', '-m', 'submodule');
    const { restore, paths } = await capture(async () => {
      commit(path('sub'));
      await write('a.md', 'changed');
    });
    expect(paths).toEqual(['a.md', 'sub']);
    expect(await restore()).toEqual(['a.md']);
    expect(await read('a.md')).toBe('base\n');
    expect(execFileSync('git', ['-C', path('sub'), 'rev-list', '--count', 'HEAD']).toString()).toBe(
      '2\n',
    );
  });
});
