import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { localCheckout } from './m6-checkout-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L20 AC 10 / R4052: ignore an incompatible inherited profile everywhere but refuse an explicit pick', async () => {
  const app = await desktop();
  const { code } = app.client;
  const { repoId, worktreeId, root, git } = await localCheckout(app, 'sha1', async ({ git }) => {
    await git('remote', 'add', 'origin', 'https://gitlab.com/team/app.git');
  });
  const add = app.db.prepare(
    "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at,is_default) values(?,?,'owner','Owner','tester','token',0,1)",
  );
  const github = 'acc_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const gitlab = 'acc_01ARZ3NDEKTSV4RRFFQ69G5FAW';
  add.run(github, 'github');
  const { value: profile } = await code.createGitProfile({
    provider: 'github',
    accountId: github,
    label: 'GitHub',
    authorName: 'Profile owner',
    authorEmail: 'test@example.invalid',
    signing: { kind: 'none' },
  });
  expect(profile.isDefault).toBe(true);
  await expect(code.updateProject({ repoId, gitProfileId: profile.id })).rejects.toMatchObject({
    code: 'git.profile_incompatible',
  });
  await expect(code.getRepo({ repoId })).resolves.toMatchObject({
    host: 'gitlab',
    forgeStatus: { state: 'no-account' },
  });
  expect((await code.forgeStatus({ repoId })).state).toBe('no-account');
  expect((await code.listGitProfiles({})).usage).toEqual({ [profile.id]: 0 });
  await writeFile(join(root, 'note.txt'), 'first\n');
  await code.stage({ worktreeId, paths: ['note.txt'] });
  const idempotencyKey = '01JM0CK0000000000000000094';
  await code.commit({ worktreeId, message: 'note', idempotencyKey });
  expect(await git('log', '-1', '--format=%an')).not.toBe('Profile owner');
  await writeFile(join(root, 'note.txt'), 'second\n');
  await code.stash({ worktreeId });
  add.run(gitlab, 'gitlab');
  await expect(code.getRepo({ repoId, preview: true })).resolves.toMatchObject({
    forgeStatus: { state: 'ok', account: { id: gitlab } },
    preview: expect.any(Object),
  });
  expect((await code.forgeStatus({ repoId })).account?.id).toBe(gitlab);
  expect((await code.listRepos({})).items[0]?.gitProfileId).toBeUndefined();
});
