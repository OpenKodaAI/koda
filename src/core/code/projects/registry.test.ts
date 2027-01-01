import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { KodaError } from '../../kernel';
import { createSyncStatus } from '../../status';
import { fixture, caller, setup } from './fixture';
import { catalog } from './catalog';
import { registry } from './registry';
import { notes } from './notes';

describe.each(['sha1', 'sha256'] as const)('%s project', (format) => {
  it('L20 AC 25: compare signed Git observations without returning any individual digests', async ({
    onTestFinished,
  }) => {
    const { deps, t, api, repoId, approve } = await setup(migratedTestDb(), format, onTestFinished);
    const preview = async () => (await api.getRepo({ repoId, preview: true }, caller)).preview;
    expect((await preview())?.changedKeys).toBeUndefined();
    const observations: [string, string][] = [
      ['http.proxy', '1'.repeat(64)],
      ['http.proxy', '2'.repeat(64)],
      ['FAKE_TOKEN', '3'.repeat(64)],
      ['pre-commit', '4'.repeat(64)],
    ];
    let gitConfigHash = 'a'.repeat(64);
    deps.git.inspect = async () => ({ gitConfigHash, entries: [], observations });
    const confirm = () => api.confirmGitConfig({ repoId, gitConfigHash }, caller);
    await confirm();
    await approve();
    const before = await preview();
    expect(before?.changedKeys).toEqual([]);
    expect(JSON.stringify(before)).not.toContain('1'.repeat(64));
    expect(t.db.conn.prepare('select git_review from repos').pluck().get()).not.toContain(
      'FAKE_TOKEN',
    );
    observations.splice(1, 2, ['http.proxy', '5'.repeat(64)], ['core.sshcommand', '6'.repeat(64)]);
    gitConfigHash = 'b'.repeat(64);
    await expect(
      api.confirmGitConfig({ repoId, gitConfigHash: before?.gitConfigHash ?? '' }, caller),
    ).rejects.toMatchObject({ code: 'code.hash_stale' });
    expect((await preview())?.changedKeys).toEqual(['***', 'core.sshcommand', 'http.proxy']);
    await confirm();
    expect((await preview())?.changedKeys).toEqual([]);
    t.db.write(({ conn }) => {
      conn.prepare("update repos set git_review='[]' where id=?").run(repoId);
    });
    expect((await preview())?.changedKeys).toBeUndefined();
    await expect(confirm()).rejects.toMatchObject({ code: 'code.untrusted' });
  });
  it('L20 §5.15: a session receives only verified Git hosts and loses them on revocation', async ({
    onTestFinished,
  }) => {
    const { deps, p, repoId, grants, root, api } = await setup(
      migratedTestDb(),
      format,
      onTestFinished,
    );
    const id = p.access.primary(repoId).worktreeId;
    const controller = new AbortController();
    deps.git.inspect = async () => ({
      gitConfigHash: 'a'.repeat(64),
      entries: [],
      remoteHosts: ['bitbucket.org'],
    });
    const checkout = await p.access.authorizeSession(id, controller.signal);
    expect(checkout.valid()).toBe(true);
    expect(checkout.remoteHosts).toEqual(['bitbucket.org']);
    const { preview } = await api.getRepo({ repoId, preview: true }, caller);
    expect(preview).not.toHaveProperty('remoteHosts');
    deps.git.inspect = async () => ({
      gitConfigHash: 'b'.repeat(64),
      entries: [],
      remoteHosts: ['unreviewed.invalid'],
    });
    await expect(p.access.authorizeSession(id, controller.signal)).rejects.toMatchObject({
      code: 'code.git_config_changed',
    });
    grants.delete(root);
    expect(checkout.valid()).toBe(false);
    await expect(p.access.authorizeSession(id, controller.signal)).rejects.toMatchObject({
      code: 'code.untrusted',
    });
  });
  it('L20 AC 25: stale config, locked vault, tampered row and revoked grant cannot authorize scripts', async ({
    onTestFinished,
  }) => {
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const { deps, root, git, grants } = await fixture(t, format);
    await git('remote', 'add', 'origin', 'https://github.com/example/demo.git');
    await mkdir(join(root, '.koda'));
    const file = join(root, '.koda/worktree.json');
    await writeFile(file, JSON.stringify({ setup: ['echo FAKE_TOKEN'] }));
    const store = catalog(deps),
      api = registry(deps, store);
    const added = await api.addProject({ path: 'a'.repeat(22) }, caller);
    const repoId = added.value.id;
    expect(added.value).toMatchObject({
      host: 'github',
      trust: 'untrusted',
      owner: 'example',
      objectFormat: format,
    });
    const preview = async () => (await api.getRepo({ repoId, preview: true }, caller)).preview;
    const before = await preview();
    expect(JSON.stringify(before)).not.toContain('FAKE_TOKEN');
    const confirm = () =>
      api.trustProject({ repoId, reviewHash: before?.reviewHash ?? '' }, caller);
    expect(before?.entries).toContainEqual({
      kind: 'file',
      name: 'AGENTS.md',
      display: 'AGENTS.md',
    });
    const inspect = deps.trust.preview;
    deps.trust.preview = async () => ({ configFiles: ['AGENTS.md'], configHash: 'f'.repeat(64) });
    await expect(confirm()).rejects.toMatchObject({ code: 'code.hash_stale' });
    deps.trust.preview = inspect;
    const sign = deps.trust.sign;
    deps.trust.sign = async () => {
      throw new KodaError('vault.locked');
    };
    await expect(confirm()).rejects.toMatchObject({ code: 'vault.locked' });
    expect(store.repo(repoId).trust).toBe('untrusted');
    deps.trust.sign = sign;
    await writeFile(file, JSON.stringify({ setup: ['changed'] }));
    await expect(confirm()).rejects.toMatchObject({ code: 'code.hash_stale' });
    const fresh = await preview();
    await api.trustProject({ repoId, reviewHash: fresh?.reviewHash ?? '' }, caller);
    await api.approveScripts({ repoId, setupHash: fresh?.setup?.hash ?? '' }, caller);
    expect((await preview())?.setup?.approved).toBe(true);
    deps.git.inspect = async () => ({ entries: [], gitConfigHash: 'b'.repeat(64) });
    await expect(store.authority(store.primary(repoId))).rejects.toMatchObject({
      code: 'code.git_config_changed',
    });
    await api.confirmGitConfig({ repoId, gitConfigHash: 'b'.repeat(64) }, caller);
    expect(await store.authority(store.primary(repoId))).toBe('b'.repeat(64));
    t.db.write(({ conn }) => conn.prepare('update repos set setup_script_hash_ok=null').run());
    expect(store.repo(repoId).trust).toBe('untrusted');
    grants.clear();
    await api.removeProject({ repoId }, caller);
    expect(await readFile(file, 'utf8')).toContain('changed');
  });
  it('L20 §2.4: notes keep the selected head and send only the selected ids', async ({
    onTestFinished,
  }) => {
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const { deps, git } = await fixture(t, format);
    const store = catalog(deps);
    const { value } = await registry(deps, store).addProject({ path: 'a'.repeat(22) }, caller);
    const api = notes(deps, store);
    const scope = value.worktrees[0]?.id ?? '';
    const input = { scope, path: 'a.md', line: 1, side: 'new' as const, body: 'one' };
    const first = await api.addNote(input, caller);
    await api.addNote({ ...input, body: 'two' }, caller);
    expect(first.value.commitSha).toBe(await git('rev-parse', 'HEAD'));
    const { sessionId } = seedToolRun(t);
    deps.sendNotes = async (_, selected) => {
      expect(selected.map((n) => n.body)).toEqual(['one']);
      return sessionId;
    };
    await api.sendNotes({ scope, noteIds: [first.value.id] }, caller);
    expect((await api.listNotes({ scope }, caller)).map((n) => n.sentToAgent)).toEqual([
      true,
      false,
    ]);
    await api.deleteNote({ id: first.value.id }, caller);
    expect(await api.listNotes({ scope }, caller)).toHaveLength(1);
  });
});

describe.each(['sha1', 'sha256'] as const)('%s recovery', (format) => {
  it('L20 AC 25: forgetting an approved project while locked still revokes its grant but passive registrations leave plain grants alone', async ({
    onTestFinished,
  }) => {
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const { deps, root, grants } = await fixture(t, format);
    const store = catalog(deps);
    const api = registry(deps, store);
    const add = async () => (await api.addProject({ path: 'b'.repeat(22) }, caller)).value.id;
    grants.set(root, 'independent-folder');
    await api.removeProject({ repoId: await add() }, caller);
    expect(grants.get(root)).toBe('independent-folder');
    const repoId = await add();
    const { preview } = await api.getRepo({ repoId, preview: true }, caller);
    await api.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
    expect(store.repo(repoId).trust).toBe('trusted');
    deps.trust.current = () => undefined;
    expect(store.repo(repoId).trust).toBe('untrusted');
    await api.removeProject({ repoId }, caller);
    expect(grants.has(root)).toBe(false);
    deps.trust.current = (path) => grants.get(path);
    const other = await add();
    const replacement = (await api.getRepo({ repoId: other, preview: true }, caller)).preview;
    await api.trustProject({ repoId: other, reviewHash: replacement?.reviewHash ?? '' }, caller);
    grants.set(root, 'independent-folder');
    await api.removeProject({ repoId: other }, caller);
    expect(grants.get(root)).toBe('independent-folder');
  });

  it('L20 §4.1: a stale checkout row cannot redirect the ready cwd to another folder', async ({
    onTestFinished,
  }) => {
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const { deps } = await fixture(t, format);
    const store = catalog(deps);
    const { value } = await registry(deps, store).addProject({ path: 'a'.repeat(22) }, caller);
    const id = store.primary(value.id).worktreeId;
    const other = join(t.dir, 'unrelated');
    await mkdir(other);
    t.db.write(({ conn }) => conn.prepare('update worktrees set path=? where id=?').run(other, id));
    expect(() => store.resolve(id)).toThrow('code.path_denied');
  });
});

it('R4667: removing a project ends its forge sync job, so the bar has nothing left to sync', async ({
  onTestFinished,
}) => {
  const { t, api, repoId, deps } = await setup(migratedTestDb(), 'sha1', onTestFinished);
  // The last poll could not reach the forge.
  const fail = () =>
    t.db.write(({ conn }) =>
      conn
        .prepare(
          `insert into sync_jobs (id, kind, target_id, state, last_started_at, last_error, network_error)
           values (?, 'forge', ?, 'failing', ?, 'net.unreachable', 1)`,
        )
        .run('forge:' + repoId, repoId, t.clock.now()),
    );
  fail();
  const sync = createSyncStatus({ db: t.db, clock: t.clock, owners: [] });
  sync.setOnline(true);

  expect(sync.view().sync).toBe('offline');
  const changed: unknown[] = [];
  deps.domainBus.on('sync_job.changed', (event) => changed.push(event));
  await api.removeProject({ repoId }, caller);

  expect(changed).toEqual([{ id: 'forge:' + repoId }]);
  expect(t.db.conn.prepare("select id from sync_jobs where kind = 'forge'").all()).toEqual([]);
  expect(sync.view()).toMatchObject({ sync: 'none', syncDetail: { jobs: [] } });
});

it('R4667: a project that no longer points at a forge has no sync job either', async ({
  onTestFinished,
}) => {
  const { t, api, repoId, git } = await setup(migratedTestDb(), 'sha1', onTestFinished);
  t.db.conn
    .prepare("insert into sync_jobs (id, kind, target_id, state) values (?, 'forge', ?, 'idle')")
    .run('forge:' + repoId, repoId);
  await git('remote', 'add', 'disk', '/srv/demo.git');
  await api.updateProject({ repoId, remoteName: 'origin' }, caller);
  const jobs = () => t.db.conn.prepare('select id from sync_jobs').all();
  expect(jobs()).toHaveLength(1);
  await api.updateProject({ repoId, remoteName: 'disk' }, caller);
  expect(jobs()).toEqual([]);
});
