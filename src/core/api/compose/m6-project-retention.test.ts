import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL } from './m4-fixture';
import { gitLabProject, mergeRequest } from './m6-gitlab-project-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L20 §5.4: renew a notice on a GitLab account change and recheck it during archive', async () => {
  const branch = 'merged-topic';
  let head = '';
  let merged = '';
  const { app, code, repoId, git } = await gitLabProject(desktop, 'sha1', (_, route) =>
    route === '/merge_requests'
      ? Response.json([
          { ...mergeRequest(head), updated_at: merged, state: 'merged', source_branch: branch },
        ])
      : new Response(null, { status: 404 }),
  );
  await app.client.settings.set({ key: 'git.autoFetch', value: 'off' });
  await app.client.settings.set({ key: 'git.autoCleanupWorktrees', value: '1d' });
  const profile = (await code.listGitProfiles({})).profiles[0];
  if (!profile?.accountId) throw new Error('Missing GitLab account');
  const owner = profile.accountId;
  await code.removeGitProfile({ id: profile.id });
  expect((await code.forgeStatus({ repoId })).account?.id).toBe(owner);
  const other = 'acc_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  app.db
    .prepare(
      "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values(?,'gitlab','other','Other','other','token',0)",
    )
    .run(other);
  const linked = join(app.home, 'merged-checkout');
  await git('worktree', 'add', '-b', branch, linked, 'HEAD');
  const tree = (await code.getRepo({ repoId })).worktrees.find((item) => !item.primary);
  if (!tree) throw new Error('Missing linked checkout');
  head = await git('rev-parse', 'HEAD');
  merged = new Date(app.clock.now()).toISOString();
  expect((await code.listPulls({ repoId, state: 'merged' })).items).toMatchObject([
    { headSha: head },
  ]);
  const count = app.db
    .prepare("select count(*) from events where name=? and json_extract(payload,'$.worktreeId')=?")
    .pluck();
  const day = 86_400_000;
  app.clock.advance(day);
  await expect.poll(() => count.get('worktree.cleanup_scheduled', tree.id), POLL).toBe(1);
  const select = async (accountId: string) => {
    await app.client.integrations.setDefaultAccount({ id: 'gitlab', accountId });
    expect((await code.forgeStatus({ repoId })).account?.id).toBe(accountId);
  };
  await select(other);
  await select(owner);
  app.clock.advance(day);
  await expect.poll(() => count.get('worktree.cleanup_scheduled', tree.id), POLL).toBe(2);
  expect((await lstat(linked)).isDirectory()).toBe(true);
  // A day-sized jump also expires the timeout of a background account check.
  const check = await app.client.integrations.checkAccount({ id: 'gitlab', accountId: owner });
  expect(check.value.status).toBe('connected');
  app.clock.advance(day);
  const registered = app.db.prepare('select 1 from worktrees where id=?');
  await expect.poll(() => registered.get(tree.id), POLL).toBeUndefined();
  await expect(lstat(linked)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await code.getRepo({ repoId })).worktrees).toMatchObject([{ primary: true }]);
});
