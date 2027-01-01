import { expect, it } from 'vitest';
import { procedureMeta } from '@koda/contracts/rpc/meta';
import { topicMatches, type StoredTopic } from '@koda/contracts/topics';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { createFeedback } from './m6-pull-feedback-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L20 §3.6 / R4053: disconnecting the forge account refreshes the project list', async () => {
  const { app, repoId } = await createFeedback(desktop);
  const { code, integrations } = app.client;
  const pull = async () =>
    (await code.listRepos({})).items[0]?.worktrees.find((w) => w.primary)?.pullRequestNumber;
  expect(await pull()).toBe(3);
  const accountId = (await code.listGitProfiles({})).profiles[0]?.accountId;
  if (!accountId) throw new Error('Missing account');
  const head = app.db.prepare('select coalesce(max(change_seq),0) from change_feed').pluck().get();
  await integrations.disconnectAccount({ id: 'gitlab', accountId });
  expect(await pull()).toBeUndefined();
  const rows = app.db
    .prepare('select topic,entity_id as entityId from change_feed where change_seq>?')
    .all(head) as StoredTopic[];
  for (const path of ['code.listRepos', 'code.getRepo']) {
    const topics = procedureMeta(path)?.topics?.({ repoId }) ?? [];
    expect(topics.some((topic) => rows.some((row) => topicMatches(topic, row)))).toBe(true);
  }
});
