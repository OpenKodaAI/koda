import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { caller, setup } from './fixture';

it('L20 §5.15: select the active remote even when another cache has a newer pull on the same branch', async ({
  onTestFinished,
}) => {
  const { api, deps, git, t, repoId, p } = await setup(migratedTestDb(), 'sha1', onTestFinished);
  const { conn } = t.db;
  const tree = p.access.primary(repoId).worktreeId;
  deps.forge.cacheScope = (id) => p.forgeSource.resolve(id)?.path;
  await git('remote', 'add', 'another', 'https://bitbucket.org/acme/next.git');
  const save = (scope: string, number: number, status: string) =>
    conn
      .prepare(
        "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull',?,'open',?,?,?)",
      )
      .run(
        repoId,
        scope + ':' + number,
        number,
        JSON.stringify({ number, sourceBranch: 'main', checks: [{ status }] }),
        t.clock.now(),
      );
  const read = async () =>
    (await api.getRepo({ repoId }, caller)).worktrees.find((w) => w.id === tree);
  save('acme/demo', 11, 'failure');
  expect(await read()).toMatchObject({ pullRequestNumber: 11, checks: 'failing' });
  const next = (await api.updateProject({ repoId, remoteName: 'another' }, caller)).value;
  expect(next.worktrees[0]?.branch).toBe('main');
  expect(next.worktrees[0]?.pullRequestNumber).toBeUndefined();
  expect(next.worktrees[0]?.checks).toBeUndefined();
  save('acme/next', 3, 'queued');
  expect(await read()).toMatchObject({ pullRequestNumber: 3, checks: 'pending' });
  await api.updateProject({ repoId, remoteName: 'origin' }, caller);
  expect(await read()).toMatchObject({ pullRequestNumber: 11, checks: 'failing' });
  deps.forge.cacheScope = () => undefined;
  expect((await read())?.checks).toBeUndefined();
  expect((await read())?.pullRequestNumber).toBeUndefined();
});

it('L20 §5.4: keep fork provenance but only show linked pull details in the active cache', async ({
  onTestFinished,
}) => {
  const { api, t, deps, repoId } = await setup(migratedTestDb(), 'sha1', onTestFinished);
  const { value: tree } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
  t.db.conn
    .prepare(
      "update worktrees set origin_kind='pull',origin_pull_head='fork',origin_pull_number=4 where id=?",
    )
    .run(tree.id);
  t.db.conn
    .prepare(
      "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull','current:4','open',0,?,0)",
    )
    .run(
      repoId,
      JSON.stringify({ number: 4, sourceBranch: 'upstream', checks: [{ status: 'success' }] }),
    );
  const read = async () =>
    (await api.getRepo({ repoId }, caller)).worktrees.find((w) => w.id === tree.id);
  expect(await read()).toMatchObject({ originPullHead: 'fork', pullRequestNumber: 4 });
  deps.forge.cacheScope = () => 'next';
  const updated = await read();
  expect(updated?.originPullHead).toBe('fork');
  expect(updated?.pullRequestNumber).toBeUndefined();
  expect(updated?.checks).toBeUndefined();
  deps.forge.cacheScope = () => 'current';
  expect(await read()).toMatchObject({ pullRequestNumber: 4, checks: 'passing' });
  t.db.conn
    .prepare("update forge_objects set state='closed' where repo_id=? and key='current:4'")
    .run(repoId);
  const closed = await read();
  expect(closed?.originPullHead).toBe('fork');
  expect(closed?.pullRequestNumber).toBeUndefined();
  expect(closed?.checks).toBeUndefined();
});

it('R4057: a pull from a fork does not belong to a branch that only shares its name', async ({
  onTestFinished,
}) => {
  const { api, t, repoId, p } = await setup(migratedTestDb(), 'sha1', onTestFinished);
  const tree = p.access.primary(repoId).worktreeId;
  const save = (number: number, fork: boolean) =>
    t.db.conn
      .prepare(
        "insert into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'pull',?,'open',?,?,0)",
      )
      .run(
        repoId,
        'current:' + number,
        number,
        JSON.stringify({
          number,
          sourceBranch: 'main',
          checks: [{ status: 'failure' }],
          ...(fork ? { fork } : {}),
        }),
      );
  const read = async () =>
    (await api.getRepo({ repoId }, caller)).worktrees.find((w) => w.id === tree);
  save(9, true);
  expect(await read()).toBeDefined();
  expect((await read())?.pullRequestNumber).toBeUndefined();
  expect((await read())?.checks).toBeUndefined();
  save(8, false);
  expect(await read()).toMatchObject({ pullRequestNumber: 8, checks: 'failing' });
});
