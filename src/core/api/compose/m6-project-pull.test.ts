import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { createFeedback } from './m6-pull-feedback-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function project() {
  const { app, repoId } = await createFeedback(desktop);
  const { code } = app.client;
  const tree = async () => (await code.getRepo({ repoId })).worktrees.find((item) => item.primary);
  const checks = (...statuses: string[]) => {
    const result = app.db
      .prepare(
        "update forge_objects set payload_json=json_set(payload_json,'$.checks',json(?)) where repo_id=? and kind='pull'",
      )
      .run(JSON.stringify(statuses.map((status) => ({ status }))), repoId);
    expect(result.changes).toBe(1);
  };
  return { app, code, tree, checks };
}
it('L20 §5.15: project the pull and its checks only for the selected GitLab login', async () => {
  const { app, code, tree, checks } = await project();
  checks('failure');
  expect(await tree()).toMatchObject({ pullRequestNumber: 3, checks: 'failing' });
  const profile = (await code.listGitProfiles({})).profiles[0];
  if (!profile?.accountId) throw new Error('Expected a bound profile');
  const accountId = 'acc_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  app.db
    .prepare(
      "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values(?,'gitlab','other','Other','other','token',0)",
    )
    .run(accountId);
  await code.updateGitProfile({ id: profile.id, patch: { accountId } });
  const other = await tree();
  expect(other).toBeDefined();
  expect([other?.pullRequestNumber, other?.checks]).toEqual([undefined, undefined]);
  await code.updateGitProfile({ id: profile.id, patch: { accountId: profile.accountId } });
  expect(await tree()).toMatchObject({ pullRequestNumber: 3, checks: 'failing' });
  app.db
    .prepare("update integration_accounts set status='expired' where id=?")
    .run(profile.accountId);
  const expired = await tree();
  expect(expired).toBeDefined();
  expect([expired?.pullRequestNumber, expired?.checks]).toEqual([undefined, undefined]);
});
it('L20 §5.15: cancellation fails a check set even while another job is queued', async () => {
  const { tree, checks } = await project();
  checks();
  expect((await tree())?.checks).toBeUndefined();
  checks('success', 'skipped');
  expect((await tree())?.checks).toBe('passing');
  checks('queued');
  expect((await tree())?.checks).toBe('pending');
  checks('cancelled');
  const alone = (await tree())?.checks;
  checks('queued', 'cancelled');
  const mixed = (await tree())?.checks;
  expect([alone, mixed]).toEqual(['failing', 'failing']);
});
