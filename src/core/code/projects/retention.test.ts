import { lstat } from 'node:fs/promises';
import { onTestFinished, expect, it } from 'vitest';
import { publishEvent } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { catalog } from './catalog';
import { caller, setup } from './fixture';
import { maintenance } from './maintenance';
import { day } from './retention';

it.each(['profile', 'default', 'binding', 'cache'] as const)(
  'L20 §5.4: require a full new day after returning to a warned account via %s',
  async (kind) => {
    const { t, api, deps, p, git, repoId } = await setup(migratedTestDb(), 'sha1', onTestFinished);
    deps.account = () => ({ provider: 'bitbucket', accountState: 'ok', handle: 'tester' });
    const profile = async (label: string) =>
      (
        await api.createGitProfile(
          {
            label,
            accountId: t.ids.next('acc'),
            provider: 'bitbucket',
            authorName: 'Tester',
            authorEmail: 'author@example.invalid',
            signing: { kind: 'none' },
          },
          caller,
        )
      ).value;
    const first = await profile('One');
    const second = await profile('Two');
    const { value: tree } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const dir = p.access.resolve(tree.id).root;
    await p.close();
    deps.settings.get = (key) => (key === 'git.autoCleanupWorktrees' ? '1d' : 'off');
    let current = first.accountId;
    deps.forge.cacheScope = (id, treeId) =>
      kind === 'cache' ? current : p.forgeSource.resolve(id, treeId)?.accountId;
    const headSha = await git('rev-parse', 'HEAD');
    const { conn } = t.db;
    const merged = conn.prepare(
      "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull',?,'merged',?,?,?)",
    );
    const change = async (target: typeof first) => {
      if (kind === 'cache') current = target.accountId;
      else if (kind === 'profile')
        await api.updateProject({ repoId, gitProfileId: target.id }, caller);
      else if (kind === 'default') await api.setDefaultGitProfile({ id: target.id }, caller);
      else
        await api.updateGitProfile(
          { id: first.id, patch: { accountId: target.accountId } },
          caller,
        );
    };
    // A second cache can also issue a notice without a profile edit.
    const accounts = kind === 'profile' || kind === 'cache' ? [first, second] : [first];
    for (const account of accounts) {
      merged.run(
        repoId,
        account.accountId + ':2',
        t.clock.now(),
        JSON.stringify({ sourceBranch: tree.branch, headSha }),
        t.clock.now(),
      );
    }
    const cycle = () => maintenance(deps, catalog(deps), api, new AbortController().signal, false);
    const notices = () =>
      conn
        .prepare("select count(*) from events where name='worktree.cleanup_scheduled'")
        .pluck()
        .get();
    t.clock.advance(day);
    await cycle();
    expect(notices()).toBe(1);
    await change(second);
    t.clock.advance(1);
    await cycle();
    const count = accounts.length;
    expect(notices()).toBe(count);
    t.clock.advance(day);
    await change(first);
    t.clock.advance(1);
    await cycle();
    const present = !!conn.prepare('select 1 from worktrees where id=?').get(tree.id);
    expect({ notices: notices(), present }).toEqual({ notices: count + 1, present: true });
    t.clock.advance(day - 1);
    await cycle();
    expect(p.access.resolve(tree.id).root).toBe(dir);
    expect(notices()).toBe(count + 1);
    t.clock.advance(1);
    await cycle();
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  },
);

it.each([false, true])(
  'L20 §5.4: a change of integration default only renews inherited notices (pinned %s)',
  async (pinned) => {
    const { t, api, deps, p, git, repoId } = await setup(migratedTestDb(), 'sha1', onTestFinished);
    const { value: tree } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const dir = p.access.resolve(tree.id).root;
    const owner = t.ids.next('acc');
    const other = t.ids.next('acc');
    let current = owner;
    if (pinned) {
      deps.account = () => ({ provider: 'bitbucket', accountState: 'ok', handle: 'tester' });
      await api.createGitProfile(
        {
          provider: 'bitbucket',
          accountId: owner,
          label: 'Pinned',
          authorName: 'Tester',
          authorEmail: 'tester@example.invalid',
          signing: { kind: 'none' },
        },
        caller,
      );
    }
    deps.settings.get = (key) => (key === 'git.autoCleanupWorktrees' ? '1d' : 'off');
    deps.forge.cacheScope = () => current;
    deps.forge.status = () => ({ state: 'ok', account: { id: current } });
    const headSha = await git('rev-parse', 'HEAD');
    t.db.conn
      .prepare(
        "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull',?,'merged',?,?,?)",
      )
      .run(
        repoId,
        owner + ':2',
        t.clock.now(),
        JSON.stringify({ sourceBranch: tree.branch, headSha }),
        t.clock.now(),
      );
    const cycle = () => maintenance(deps, catalog(deps), api, new AbortController().signal, false);
    const change = (accountId: typeof owner) => {
      if (!pinned) current = accountId;
      t.db.write((tx) => {
        publishEvent(deps, tx, 'integration.default_changed', caller.principal, {
          integrationId: 'bitbucket',
          accountId,
          actor: caller.principal,
        });
      });
    };
    t.clock.advance(day);
    await cycle();
    change(other);
    t.clock.advance(day);
    change(owner);
    t.clock.advance(1);
    await cycle();
    const notices = t.db.conn
      .prepare("select count(*) from events where name='worktree.cleanup_scheduled'")
      .pluck();
    if (pinned) {
      expect(notices.get()).toBe(1);
      await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    expect(notices.get()).toBe(2);
    t.clock.advance(day - 1);
    await cycle();
    expect(p.access.resolve(tree.id).root).toBe(dir);
    t.clock.advance(1);
    await cycle();
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  },
);
