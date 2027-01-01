import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { panelCheckouts } from './panel-fixture';
import { caller } from './fixture';

const checkout = panelCheckouts(migratedTestDb);

describe.each(['sha1', 'sha256'] as const)('L20 §5.5, §8 / AC 1: live %s panel', (format) => {
  it('reads a single working delta at the base, separates a mixed index and notices an external ref update', async ({
    onTestFinished,
  }) => {
    const { git, file, refresh, totals, deps } = await checkout(format, onTestFinished);
    const start = await git('rev-parse', 'HEAD');
    const run = deps.git.run;
    let numstats = 0;
    deps.git.run = async (input) => {
      if (input.argv.includes('--numstat')) numstats++;
      return run(input);
    };
    await writeFile(file, 'one\ntwo\n');
    expect((await refresh()).changes).toMatchObject([
      { path: 'a.md', added: 2, removed: 1, staged: false },
    ]);
    expect(totals()).toEqual({ added: 2, removed: 1 });
    expect.soft(numstats).toBe(1);

    await git('add', '--', 'a.md');
    await writeFile(file, 'three\n');
    expect((await refresh()).changes).toMatchObject([
      { path: 'a.md', added: 2, removed: 1, staged: true },
      { path: 'a.md', added: 1, removed: 2, staged: false },
    ]);
    expect(totals()).toEqual({ added: 1, removed: 1 });
    await git('commit', '-m', 'outside');
    const head = await git('rev-parse', 'HEAD');
    expect((await refresh()).ahead).toBe(0);
    expect(totals()).toEqual({ added: 1, removed: 2 });
    await git('update-ref', 'refs/remotes/origin/main', start);
    const observed = await refresh();
    expect(observed).toMatchObject({ ahead: 1, behind: 0 });
    expect(observed.recentCommits.map((c) => c.sha).slice(0, 2)).toEqual([head, start]);
    expect(observed.changes).toMatchObject([{ added: 1, removed: 2, staged: false }]);
    expect(totals()).toEqual({ added: 1, removed: 1 });
    await git('update-ref', 'refs/remotes/origin/main', head);
    expect((await refresh()).ahead).toBe(0);
    expect(totals()).toEqual({ added: 1, removed: 2 });
  });

  it('keeps deleted and untracked paths separate from a subsequent staged rename and same-size edits', async ({
    onTestFinished,
  }) => {
    const { git, file, root, refresh, diff, deps } = await checkout(format, onTestFinished);
    const name = 'new name.md',
      next = join(root, name);
    await rename(file, next);
    expect((await refresh()).changes).toMatchObject([
      { path: 'a.md', status: 'deleted', staged: false },
      { path: name, status: 'untracked', staged: false, added: 1 },
    ]);
    expect(await diff('a.md')).toMatchObject({ status: 'deleted', removed: 1 });
    expect(await diff(name)).toMatchObject({ status: 'added', added: 1 });
    await git('add', '-A', '--', '.');
    const index = join(root, '.git/index'),
      before = await readFile(index);
    await writeFile(next, 'line\n');
    expect(await diff(name, true)).toMatchObject({ status: 'renamed', previousPath: 'a.md' });
    await expect(diff('a.md', true)).rejects.toMatchObject({ code: 'git.path_not_changed' });
    expect(await diff(name)).toMatchObject({
      status: 'modified',
      previousPath: 'a.md',
      added: 1,
      removed: 1,
    });
    await writeFile(next, 'FAKE_TOKEN\n');
    const read = await diff(name);
    expect(JSON.stringify(read)).not.toContain('FAKE_TOKEN');
    expect(read.hunks[0]?.lines).toContainEqual(
      expect.objectContaining({ kind: 'add', content: '***' }),
    );
    await writeFile(next, 'public.txt\n');
    expect((await diff(name)).hunks[0]?.lines).toContainEqual(
      expect.objectContaining({ kind: 'add', content: 'public.txt' }),
    );
    const allowed = deps.allowed;
    deps.allowed = (path) => path !== file && allowed(path);
    await expect(diff(name, true)).rejects.toMatchObject({ code: 'code.path_denied' });
    expect(await readFile(index)).toEqual(before);
  });

  it('L20 §5.19: unstage both literal rename paths without resetting the rest of the index', async ({
    onTestFinished,
  }) => {
    const { api, git, root, refresh } = await checkout(format, onTestFinished);
    const path = 'after [one].md';
    await git('mv', '--', 'a.md', path);
    await writeFile(join(root, 'keep.md'), 'separate change');
    await git('add', '--', 'keep.md');
    const state = await refresh();
    expect(state.changes).toContainEqual(
      expect.objectContaining({ path, previousPath: 'a.md', status: 'renamed', staged: true }),
    );
    const { value } = await api.unstage(
      { worktreeId: state.worktreeId, paths: ['a.md', path] },
      caller,
    );
    expect(await git('diff', '--cached', '--name-only')).toBe('keep.md');
    expect(value.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'a.md', staged: false, status: 'deleted' }),
        expect.objectContaining({ path, staged: false, status: 'untracked' }),
        expect.objectContaining({ path: 'keep.md', staged: true }),
      ]),
    );
    expect(await readFile(join(root, path), 'utf8')).toBe('base\n');
  });

  it('counts binary changes as zero and resolves conflicts against HEAD', async ({
    onTestFinished,
  }) => {
    const { git, file, refresh, diff, totals } = await checkout(format, onTestFinished);
    await writeFile(file, Buffer.from([0, 1, 2]));
    expect((await refresh()).changes).toMatchObject([{ status: 'modified', added: 0, removed: 0 }]);
    expect(await diff('a.md')).toMatchObject({ binary: true, hunks: [] });
    await git('switch', '-c', 'other');
    await writeFile(file, 'other\n');
    await git('commit', '-am', 'other');
    await git('switch', 'main');
    await writeFile(file, 'main\n');
    await git('commit', '-am', 'main');
    await expect(git('merge', '--no-commit', 'other')).rejects.toThrow('exit 1');
    expect((await refresh()).changes).toMatchObject([{ status: 'conflicted', staged: false }]);
    const [added, removed] = (await git('diff', '--numstat', 'HEAD', '--')).split('\t');
    expect(totals()).toEqual({ added: Number(added), removed: Number(removed) });
  });

  it('confines the requested file before either read and waits for both before returning a failure', async ({
    onTestFinished,
  }) => {
    const { file, diff, deps } = await checkout(format, onTestFinished);
    await writeFile(file, 'changed\n');
    const allowed = deps.allowed;
    deps.allowed = (path) => path !== file && allowed(path);
    let listing = false,
      patch = false,
      finished = false;
    const run = deps.git.run;
    deps.git.run = async (input) => {
      if (input.argv[0] === 'status') {
        listing = true;
        throw new Error('listing failed');
      }
      patch = true;
      try {
        return await run(input);
      } finally {
        finished = true;
      }
    };
    await expect(diff('a.md')).rejects.toMatchObject({ code: 'code.path_denied' });
    expect(listing || patch).toBe(false);
    deps.allowed = allowed;
    await expect(diff('a.md')).rejects.toThrow('listing failed');
    expect(listing && patch && finished).toBe(true);
  });

  it('runs only one porcelain command when the panel and a file refresh together', async ({
    onTestFinished,
  }) => {
    const { file, refresh, diff, deps } = await checkout(format, onTestFinished);
    await writeFile(file, 'changed\n');
    const run = deps.git.run;
    let active = 0,
      peak = 0,
      release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    deps.git.run = async (input) => {
      if (input.argv[0] !== 'status') {
        release();
        return run(input);
      }
      peak = Math.max(peak, ++active);
      try {
        if (active > 1) release();
        await gate;
        return await run(input);
      } finally {
        active--;
      }
    };
    const panel = refresh();
    await vi.waitFor(() => expect(active).toBe(1));
    const [state, patch] = await Promise.all([panel, diff('a.md')]);
    expect(state.changes[0]?.added).toBe(1);
    expect(patch.added).toBe(1);
    expect(peak).toBe(1);
  });
});
