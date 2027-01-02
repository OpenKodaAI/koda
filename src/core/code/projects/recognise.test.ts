import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { caller, fixture } from './fixture';
import { createProjects } from './index';

/** A folder that gets a repository, and one that loses it (L20 §5.1, ADR 0212). */

async function setup(name = 'notes') {
  const t = migratedTestDb();
  const f = await fixture(t, 'sha1');
  const root = join(t.dir, name);
  await mkdir(root, { recursive: true });
  f.deps.grants.redeem = () => ({ kind: 'directory', path: root });
  const p = createProjects(f.deps);
  onTestFinished(async () => {
    await p.close();
    t.close();
  });
  const add = async () => (await p.service.addProject({ path: 'a'.repeat(22) }, caller)).value;
  const init = (at = root) =>
    f.deps.git.run({
      ...{ cwd: at, argv: ['init', '--quiet', '-b', 'main'] },
      signal: new AbortController().signal,
    });
  return { ...f, t, p, root, add, init, api: p.service };
}
const signal = () => new AbortController().signal;

it('a page that is open hears of it without a question', async () => {
  const { t, api, add, init } = await setup();
  const { id: repoId } = await add();
  await api.getRepo({ repoId }, caller);
  const before = t.feed.head();
  await init();
  await expect
    .poll(
      () => {
        t.clock.advance(1_000);
        return t.db.conn.prepare('select git from repos where id = ?').pluck().get(repoId);
      },
      { timeout: 10_000 },
    )
    .toBe(1);
  expect(t.feed.head()).toBeGreaterThan(before);
});

it('a folder that cannot be read for a moment keeps what it was', async () => {
  const { deps, api, add, root } = await setup();
  const { id: repoId } = await add();
  const { lstat } = deps.workspace;
  deps.workspace.lstat = async (path) => {
    if (path.startsWith(root)) throw new KodaError('guardrail.denied');
    return lstat(path);
  };
  expect((await api.listRepos({}, caller)).items).toMatchObject([{ id: repoId, git: false }]);
});

it('a repository whose folder is gone does not become a folder without Git', async () => {
  const { api, add, init, root } = await setup();
  await init();
  const { id: repoId, git } = await add();
  expect(git).toBeUndefined();
  await rm(root, { recursive: true });
  const [listed] = (await api.listRepos({}, caller)).items;
  expect(listed).toMatchObject({ id: repoId });
  expect(listed?.git).toBeUndefined();
});

it('the trust of the folder holds only for what `git init` writes', async () => {
  const { deps, p, api, add, init } = await setup();
  const { id: repoId } = await add();
  const { preview } = await api.getRepo({ repoId, preview: true }, caller);
  await api.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
  const { worktreeId } = p.access.primary(repoId);
  expect((await p.access.authorizeSession(worktreeId, signal())).git).toBe(false);
  await init();
  const digest = '1'.repeat(64);
  const inspected = (observations: [string, string][], hook = 'pre-push.sample') => {
    deps.git.inspect = async () => ({
      gitConfigHash: 'b'.repeat(64),
      entries: [{ kind: 'hook', name: hook, display: 'hooks/' + hook }],
      observations,
    });
  };
  inspected([['core.bare', digest]]);
  expect((await p.access.authorizeSession(worktreeId, signal())).git).toBe(true);
  for (const [key, hook] of [
    ['remote.origin.url', undefined],
    ['core.bare', 'pre-push'],
  ] as const) {
    inspected([[key, digest]], hook);
    await expect(p.access.authorizeSession(worktreeId, signal()), key).rejects.toMatchObject({
      code: 'code.git_config_changed',
    });
  }
});

it('a link in the place of the folder is refused', async () => {
  const { p, api, add, root, t } = await setup();
  const { id: repoId } = await add();
  const { preview } = await api.getRepo({ repoId, preview: true }, caller);
  await api.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
  const { worktreeId } = p.access.primary(repoId);
  const other = join(t.dir, 'other');
  await mkdir(other);
  await writeFile(join(other, 'secret'), 'x');
  await rm(root, { recursive: true });
  await symlink(other, root, 'dir');
  expect(() => p.access.resolve(worktreeId)).toThrow(
    expect.objectContaining({ code: 'code.path_denied' }) as Error,
  );
});

it('a linked worktree of a project that is here opens that project', async () => {
  const { t, api, add, init, root, deps } = await setup();
  await init();
  const git = (...argv: [string, ...string[]]) =>
    deps.git.run({ cwd: root, argv, signal: signal() });
  await git('commit', '--quiet', '--allow-empty', '-m', 'first');
  const linked = join(t.dir, 'linked');
  await git('worktree', 'add', '-b', 'topic', linked);
  const main = await add();
  deps.grants.redeem = () => ({ kind: 'directory', path: linked });
  expect((await api.addProject({ path: 'a'.repeat(22) }, caller)).value.id).toBe(main.id);
});

it('a `.git` that leads somewhere else is no folder without Git', async () => {
  const { t, p, api, add, root } = await setup();
  const elsewhere = join(t.dir, 'elsewhere');
  await mkdir(elsewhere);
  const link = () => writeFile(join(root, '.git'), `gitdir: ${elsewhere}\n`);
  await link();
  // Git follows it, with settings that run programs, and the review would say that there is none.
  await expect(add()).rejects.toMatchObject({ code: 'git.not_a_repository' });
  expect((await api.listRepos({}, caller)).items).toEqual([]);

  // The same when it comes later: nobody trusts it unseen, and a trust from before does not cover it.
  await rm(join(root, '.git'));
  const { id: repoId } = await add();
  const review = () => api.getRepo({ repoId, preview: true }, caller);
  await link();
  await expect(review()).rejects.toMatchObject({ code: 'git.not_a_repository' });
  await rm(join(root, '.git'));
  const { preview } = await review();
  await api.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' }, caller);
  const { worktreeId } = p.access.primary(repoId);
  expect((await p.access.authorizeSession(worktreeId, signal())).git).toBe(false);
  await link();
  await expect(p.access.authorizeSession(worktreeId, signal())).rejects.toMatchObject({
    code: 'code.git_config_changed',
  });
});
