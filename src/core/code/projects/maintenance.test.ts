import { lstat } from 'node:fs/promises';
import { describe, expect, it, vi, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { fixture, setup, caller } from './fixture';
import { createProjects } from './index';
import { maintenance } from './maintenance';
import { catalog } from './catalog';
import { prune } from './checkpoints';

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 25 / L20 AC 26: %s reconfirmation gates background fetch and private refs expire',
  async (format) => {
    const t = migratedTestDb();
    const { deps, git } = await fixture(t, format);
    const p = createProjects(deps);
    onTestFinished(async () => {
      await p.close();
      t.close();
    });
    const { value } = await p.service.addProject({ path: 'a'.repeat(22) }, caller);
    const repoId = value.id;
    const preview = await p.service.getRepo({ repoId, preview: true }, caller);
    await p.service.trustProject({ repoId, reviewHash: preview.preview?.reviewHash ?? '' }, caller);
    const w = p.access.primary(repoId);
    const cp = await p.access.createCheckpoint(w.worktreeId, {
      sessionId: t.ids.next('ses'),
      label: 'run-start',
    });
    await p.close();
    t.clock.advance(31 * 86400000);
    const signal = new AbortController().signal;
    await prune(deps, w, signal);
    expect(await git('for-each-ref', '--format=%(refname)', 'refs/koda')).not.toContain(cp.ref);
    const fetch = vi.spyOn(p.service, 'fetch');
    deps.git.inspect = async () => ({ entries: [], gitConfigHash: 'f'.repeat(64) });
    const run = vi.spyOn(deps.git, 'run');
    await maintenance(deps, catalog(deps), p.service, signal);
    expect(fetch).toHaveBeenCalled();
    expect(run.mock.calls.some(([input]) => input.transfer)).toBe(false);
  },
);

describe.each(['sha1', 'sha256'] as const)('%s recovery', (format) => {
  it('L20 §4.2: a listed checkout recovers from a torn add while interrupted setup fails without replay', async ({
    onTestFinished,
  }) => {
    const { p, t, deps, api, repoId, scripts } = await setup(
      migratedTestDb(),
      format,
      onTestFinished,
    );
    const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const primary = p.access.primary(repoId).worktreeId;
    expect(p.trustedProjects()).toEqual([{ id: repoId, path: p.access.primary(repoId).root }]);
    const original = deps.trust.current;
    deps.trust.current = () => undefined;
    try {
      expect(p.trustedProjects()).toEqual([]);
    } finally {
      deps.trust.current = original;
    }
    await p.close();
    t.db.write((tx) => {
      tx.conn.prepare("update worktrees set state='creating' where id=?").run(value.id);
      tx.conn
        .prepare("update worktrees set state='setup',setup_state='running' where id=?")
        .run(primary);
    });
    const reopened = createProjects(deps);
    try {
      const before = t.db.conn.prepare('SELECT state FROM worktrees WHERE id=?').pluck();
      expect(before.get(primary)).toBe('setup');
      expect(before.get(value.id)).toBe('creating');
      reopened.start();
      reopened.start();
      const repo = await reopened.service.getRepo({ repoId }, caller);
      expect(repo.worktrees).toContainEqual(
        expect.objectContaining({ id: value.id, state: 'ready' }),
      );
      expect(repo.worktrees).toContainEqual(
        expect.objectContaining({ id: primary, state: 'ready', setupState: 'failed' }),
      );
      expect(scripts).toEqual([]);
    } finally {
      await reopened.close();
    }
  });
  it('L20 §5.4: keep survives maintenance and resuming requires a fresh day of notice', async ({
    onTestFinished,
  }) => {
    const { p, t, deps, api, repoId, git } = await setup(migratedTestDb(), format, onTestFinished);
    const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const worktreeId = value.id;
    const dir = p.access.resolve(worktreeId).root;
    const primary = p.access.primary(repoId).worktreeId;
    await p.close();
    await expect(
      api.updateProject({ repoId, cleanup: { worktreeId: primary, keep: true } }, caller),
    ).rejects.toMatchObject({ code: 'worktree.primary' });
    const day = 86400000;
    const notices = () =>
      t.db.conn
        .prepare("select count(*) from events where name='worktree.cleanup_scheduled'")
        .pluck()
        .get();
    const cycle = () => maintenance(deps, catalog(deps), api, new AbortController().signal, false);
    deps.settings.get = (key) => (key === 'git.autoCleanupWorktrees' ? '1d' : 'off');
    const headSha = await git('rev-parse', 'HEAD');
    t.db.write((tx) =>
      tx.conn
        .prepare(
          "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull','current:2','merged',?,?,?)",
        )
        .run(
          repoId,
          t.clock.now(),
          JSON.stringify({ sourceBranch: value.branch, headSha }),
          t.clock.now(),
        ),
    );
    t.clock.advance(day);
    deps.forge.cacheScope = () => undefined;
    await cycle();
    deps.forge.cacheScope = () => 'other';
    await cycle();
    expect(notices()).toBe(0);
    deps.forge.cacheScope = () => 'current';
    await cycle();
    expect(notices()).toBe(1);
    const keep = async (flag: boolean) => {
      const { value } = await api.updateProject(
        { repoId, cleanup: { worktreeId, keep: flag } },
        caller,
      );
      expect(value.worktrees.find((w) => w.id === worktreeId)?.keepAfterMerge).toBe(flag);
    };
    await keep(true);
    t.clock.advance(2 * day);
    await cycle();
    expect(p.access.resolve(worktreeId).root).toBe(dir);
    await keep(false);
    t.clock.advance(1);
    await cycle();
    expect(notices()).toBe(2);
    t.db.write((tx) =>
      tx.conn.prepare("update forge_objects set key='other:2' where repo_id=?").run(repoId),
    );
    deps.forge.cacheScope = () => 'other';
    t.clock.advance(day);
    await cycle();
    expect(notices()).toBe(3);
    t.clock.advance(day - 1);
    await cycle();
    expect(p.access.resolve(worktreeId).root).toBe(dir);
    t.clock.advance(1);
    await cycle();
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it.each([
    ['a merged branch with a different local head', { fork: undefined }],
    ['a branch that shares its name and head with a merged fork (R4057)', { fork: true }],
  ])('L20 §5.4: %s is not a cleanup target', async (_, { fork }) => {
    const { p, t, deps, api, repoId, git } = await setup(migratedTestDb(), format, onTestFinished);
    const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const dir = p.access.resolve(value.id).root;
    await p.close();
    deps.settings.get = (key) => (key === 'git.autoCleanupWorktrees' ? '1d' : 'off');
    const headSha = fork ? await git('rev-parse', 'HEAD') : '1'.repeat(format === 'sha1' ? 40 : 64);
    t.db.write((tx) =>
      tx.conn
        .prepare(
          "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull','current:1','merged',?,?,?)",
        )
        .run(
          repoId,
          t.clock.now(),
          JSON.stringify({ sourceBranch: value.branch, headSha, fork }),
          t.clock.now(),
        ),
    );
    for (let i = 0; i < 2; i++) {
      t.clock.advance(86400000);
      await maintenance(deps, catalog(deps), api, new AbortController().signal, false);
    }
    expect(p.access.resolve(value.id).root).toBe(dir);
    expect(
      t.db.conn
        .prepare("select count(*) from events where name='worktree.cleanup_scheduled'")
        .pluck()
        .get(),
    ).toBe(0);
  });
  it('L20 §5.4: cleanup warns before deleting and the final check protects a busy terminal', async ({
    onTestFinished,
  }) => {
    const { p, t, deps, api, repoId, git } = await setup(migratedTestDb(), format, onTestFinished);
    const headSha = await git('rev-parse', 'HEAD');
    const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const worktreeId = value.id;
    const dir = p.access.resolve(worktreeId).root;
    await p.close();
    deps.settings.get = (key) => (key === 'git.autoCleanupWorktrees' ? '1d' : 'off');
    t.db.write((tx) =>
      tx.conn
        .prepare(
          "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull','current:1','merged',?,?,?)",
        )
        .run(
          repoId,
          t.clock.now(),
          JSON.stringify({ sourceBranch: value.branch, headSha }),
          t.clock.now(),
        ),
    );
    const cycle = () => maintenance(deps, catalog(deps), api, new AbortController().signal, false);
    t.clock.advance(86400000);
    await cycle();
    expect(
      t.db.conn
        .prepare("select count(*) from events where name='worktree.cleanup_scheduled'")
        .pluck()
        .get(),
    ).toBe(1);
    expect(p.access.resolve(worktreeId).root).toBe(dir);
    const terminal = t.ids.next('trm');
    t.db.write((tx) =>
      tx.conn
        .prepare(
          "insert into terminals(id,worktree_id,title,cwd,shell,kind,state,cols,rows,created_at) values(?,?,'Busy',?,'sh','user','running',80,24,?)",
        )
        .run(terminal, worktreeId, dir, t.clock.now()),
    );
    t.clock.advance(86400000);
    await cycle();
    expect(p.access.resolve(worktreeId).root).toBe(dir);
    t.db.write((tx) =>
      tx.conn.prepare("update terminals set state='exited' where id=?").run(terminal),
    );
    await cycle();
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
