import { writeFile, readFile, chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { fixture, caller } from './fixture';
import { createProjects } from './index';
import type { ObjectFormat } from '../ports';

async function panel(format: ObjectFormat, onTestFinished: (cb: () => Promise<void>) => void) {
  const t = migratedTestDb(),
    f = await fixture(t, format);
  const p = createProjects(f.deps);
  onTestFinished(async () => {
    await p.close();
    t.close();
  });
  const api = p.service;
  const { value } = await api.addProject({ path: 'a'.repeat(22) }, caller);
  const repoId = value.id;
  const { preview } = await api.getRepo({ repoId, preview: true }, caller);
  await api.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
  const worktreeId = p.access.primary(repoId).worktreeId;
  return { ...f, t, p, repoId, api, worktreeId };
}
describe.each(['sha1', 'sha256'] as const)('%s panel', (format) => {
  it('L20 AC 6 / L20 AC 8 / L20 AC 9: real stage, unstage, diff and profile commit after a durable receipt claim', async ({
    onTestFinished,
  }) => {
    const { api, worktreeId, root, t, git, deps } = await panel(format, onTestFinished);
    await api.createGitProfile(
      {
        label: 'Owner',
        provider: 'local',
        authorEmail: 'owner@example.invalid',
        authorName: 'Owner',
        signing: { kind: 'none' },
      },
      caller,
    );
    const path = 'a.md',
      file = join(root, path),
      paths = [path];
    await writeFile(file, 'next\n');
    expect((await api.diff({ worktreeId, path, staged: false }, caller)).hunks[0]?.lines).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'add', content: 'next' })]),
    );
    const staged = await api.stage({ worktreeId, paths }, caller);
    expect(staged.value.changes).toMatchObject([{ staged: true, path }]);
    await writeFile(file, 'dirty\n');
    expect((await api.sourceControl({ worktreeId }, caller)).changes).toHaveLength(2);
    await api.unstage({ worktreeId, paths }, caller);
    await api.stage({ worktreeId, paths }, caller);
    const before = await readFile(join(root, '.git/config'), 'utf8');
    const durable = vi.spyOn(t.db, 'writeDurable');
    const run = deps.git.run;
    deps.git.run = async (input) => {
      if (input.argv[0] === 'commit') expect(durable).toHaveBeenCalled();
      return run(input);
    };
    const committed = await api.commit(
      { worktreeId, message: 'one', idempotencyKey: t.ids.ulid() },
      caller,
    );
    expect(committed.value.sha).toBe(await git('rev-parse', 'HEAD'));
    expect(await git('log', '-1', '--pretty=%an')).toBe('Owner');
    expect(await git('log', '-1', '--pretty=%ae')).toBe('owner@example.invalid');
    expect(await readFile(join(root, '.git/config'), 'utf8')).toBe(before);
    expect(committed.value.state.changes).toHaveLength(0);
    expect((await api.log({ worktreeId }, caller)).items[0]?.message).toBe('one');
  });
  it('L20 AC 27: debounce native events and keep a single trailing refresh during slow Git', async ({
    onTestFinished,
  }) => {
    const { api, t, worktreeId, deps } = await panel(format, onTestFinished);
    let change = () => {};
    deps.workspace.watch = (_root, { recursive }, event) => {
      // The other watch is the one of the Git directory.
      if (recursive) change = () => event({ kind: 'change', path: 'a.md' });
      return { mode: 'native', pollIntervalMs: null, [Symbol.dispose]() {} };
    };
    expect((await api.sourceControl({ worktreeId }, caller)).polling).toBe(false);
    const before = t.feed.head();
    const run = deps.git.run;
    let count = 0,
      concurrent = 0,
      peak = 0,
      release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    deps.git.run = async (input) => {
      if (input.argv[0] !== 'status') return run(input);
      count++;
      peak = Math.max(peak, ++concurrent);
      try {
        if (count === 1) await gate;
        return await run(input);
      } finally {
        concurrent--;
      }
    };
    try {
      change();
      t.clock.advance(299);
      change();
      t.clock.advance(299);
      await Promise.resolve();
      expect(count).toBe(0);
      t.clock.advance(1);
      await vi.waitFor(() => expect(count).toBe(1));
      for (let i = 0; i < 3; i++) {
        change();
        t.clock.advance(300);
        await Promise.resolve();
      }
      expect(count).toBe(1);
    } finally {
      release();
    }
    await vi.waitFor(() => expect(t.feed.head()).toBeGreaterThanOrEqual(before + 2), {
      timeout: 5000,
    });
    await api.sourceControl({ worktreeId }, caller);
    expect(peak).toBe(1);
    expect(count).toBe(3);
  });
  it('L20 AC 28: stash pop conflict retains the stash', async ({ onTestFinished }) => {
    const { root, api, git, worktreeId } = await panel(format, onTestFinished);
    const file = join(root, 'a.md');
    await writeFile(file, 'one');
    await api.stash({ worktreeId, message: 'one' }, caller);
    expect(await api.stashList({ worktreeId }, caller)).toMatchObject([{ index: 0, files: 1 }]);
    await api.stashPop({ worktreeId, index: 0 }, caller);
    expect(await readFile(file, 'utf8')).toBe('one');
    await api.stash({ worktreeId }, caller);
    await writeFile(file, 'two');
    await git('commit', '-am', 'other');
    await expect(api.stashPop({ worktreeId, index: 0 }, caller)).rejects.toMatchObject({
      code: 'git.stash_conflict',
    });
    expect(await api.stashList({ worktreeId }, caller)).toHaveLength(1);
  });
  it('L20 AC 27 / L20 AC 43: polling reports changes, executable paths only reveal; untracked discard uses trash', async ({
    onTestFinished,
  }) => {
    const { api, t, worktreeId, root, deps } = await panel(format, onTestFinished);
    expect((await api.sourceControl({ worktreeId }, caller)).polling).toBe(true);
    await writeFile(join(root, 'two lines'), 'one\ntwo');
    await writeFile(join(root, 'binary'), Buffer.from([1, 0, 2]));
    const changes = (await api.sourceControl({ worktreeId }, caller)).changes;
    expect(changes).toContainEqual(expect.objectContaining({ path: 'two lines', added: 2 }));
    expect(changes).toContainEqual(expect.objectContaining({ path: 'binary', added: 0 }));
    const before = t.feed.head();
    await writeFile(join(root, 'a.md'), 'changed');
    t.clock.advance(5000);
    await vi.waitFor(() => expect(t.feed.head()).toBeGreaterThan(before), { timeout: 5000 });
    const open = vi.fn(async () => {});
    deps.open = open;
    await mkdir(join(root, 'x.app'));
    await writeFile(join(root, 'x.command'), 'echo');
    await writeFile(join(root, 'script'), '#!/bin/sh');
    await chmod(join(root, 'script'), 0o755);
    await writeFile(join(root, 'text.md'), '#!/usr/bin/env fixture');
    const list = (await api.sourceControl({ worktreeId }, caller)).changes;
    for (const path of ['x.command', 'script', 'text.md'])
      expect(list.find((row) => row.path === path)?.revealOnly).toBe(true);
    expect(
      (await api.diff({ worktreeId, path: 'text.md', staged: false }, caller)).revealOnly,
    ).toBe(true);
    expect((await api.diff({ worktreeId, path: 'a.md', staged: false }, caller)).revealOnly).toBe(
      false,
    );
    await writeFile(join(root, 'text.md'), 'plain text');
    expect((await api.openInEditor({ worktreeId, path: 'text.md' }, caller)).value.revealed).toBe(
      false,
    );
    for (const path of ['x.app', 'x.command', 'script', 'a.md']) {
      const { value } = await api.openInEditor({ worktreeId, path }, caller);
      expect(value.revealed).toBe(path !== 'a.md');
      expect(open).toHaveBeenLastCalledWith(join(root, path), value.revealed);
    }
    await expect(api.openInEditor({ worktreeId, path: '../outside' }, caller)).rejects.toBeTruthy();
    await api.discard({ worktreeId, paths: ['x.command', 'a.md'] }, caller);
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('base\n');
    await expect(readFile(join(root, 'x.command'))).rejects.toMatchObject({ code: 'ENOENT' });
    t.db.write((tx) => tx.conn.prepare("update repos set host_id='hst_remote'").run());
    await expect(api.openInEditor({ worktreeId, path: 'a.md' }, caller)).rejects.toMatchObject({
      code: 'code.path_denied',
      messageRef: { params: { reason: 'host' } },
    });
    expect(open).toHaveBeenCalledTimes(5);
  });
});

it('L20 §5.5: a binary diff stays opaque, large line counts are truncated, status retains rename sources', async () => {
  const { parseDiff } = await import('./diff');
  const { porcelain } = await import('./porcelain');
  const change = {
    path: 'new name.md',
    status: 'modified' as const,
    added: 0,
    removed: 0,
    staged: true,
  };
  expect(parseDiff(change, 'Binary files a and b differ')).toMatchObject({
    binary: true,
    hunks: [],
  });
  const large = parseDiff(change, '@@ -0,0 +1,5001 @@\n' + '+row\n'.repeat(5001));
  expect(large).toMatchObject({ truncated: true, added: 5000 });
  expect(
    porcelain('2 RM N... 100644 100644 100644 a b R100 new name.md\0old name.md\0').changes,
  ).toMatchObject([
    { previousPath: 'old name.md', path: 'new name.md', status: 'renamed', staged: true },
    { path: 'new name.md', status: 'modified', staged: false },
  ]);
});

describe.each(['sha1', 'sha256'] as const)('%s recovery', (format) => {
  it('L20 §3: fetch distinguishes an unknown repository from a missing primary checkout', async ({
    onTestFinished,
  }) => {
    const { api, repoId, worktreeId, t, deps } = await panel(format, onTestFinished);
    const run = vi.spyOn(deps.git, 'run');
    await expect(api.fetch({ repoId: t.ids.next('rep') }, caller)).rejects.toMatchObject({
      code: 'code.repo_not_found',
    });
    t.db.conn
      .prepare("update worktrees set origin_kind='ref',is_primary=0 where id=?")
      .run(worktreeId);
    await expect(api.fetch({ repoId }, caller)).rejects.toMatchObject({
      code: 'code.worktree_not_found',
    });
    expect(run).not.toHaveBeenCalled();
  });
  it('L20 AC 25: changed Git config halts commit, push and foreground fetch before any effect', async ({
    onTestFinished,
  }) => {
    const { api, repoId, worktreeId, t, deps } = await panel(format, onTestFinished);
    deps.git.inspect = async () => ({ entries: [], gitConfigHash: 'b'.repeat(64) });
    const run = vi.spyOn(deps.git, 'run');
    const error = { code: 'code.git_config_changed' };
    await expect(
      api.commit({ worktreeId, message: 'unsafe', idempotencyKey: t.ids.ulid() }, caller),
    ).rejects.toMatchObject(error);
    await expect(
      api.push({ worktreeId, idempotencyKey: t.ids.ulid() }, caller),
    ).rejects.toMatchObject(error);
    await expect(api.fetch({ repoId }, caller)).rejects.toMatchObject(error);
    expect(run.mock.calls.some(([input]) => input.argv[0] === 'commit' || input.transfer)).toBe(
      false,
    );
  });
});
