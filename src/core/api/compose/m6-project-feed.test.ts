import { expect, it } from 'vitest';
import { procedureMeta } from '@koda/contracts/rpc/meta';
import { topicMatches, type StoredTopic } from '@koda/contracts/topics';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, type Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { localCheckout } from './m6-checkout-fixture';
import { gitLabProject, mergeRequest } from './m6-gitlab-project-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

function observe(t: Desktop, repoId: string) {
  const latest = () =>
    t.db.prepare('select coalesce(max(change_seq),0) from change_feed').pluck().get();
  let head = latest();
  const topics = (path: string, id: string) => procedureMeta(path)?.topics?.({ repoId: id }) ?? [];
  return (label: string, expected = true) => {
    const rows = t.db
      .prepare(
        'select topic,entity_id as entityId from change_feed where change_seq>? order by change_seq',
      )
      .all(head) as StoredTopic[];
    head = latest();
    function matches(path: string, id: string) {
      return topics(path, id).some((topic) => rows.some((row) => topicMatches(topic, row)));
    }
    expect.soft(matches('code.listRepos', repoId), label + ' sidebar').toBe(expected);
    expect.soft(matches('code.getRepo', repoId), label + ' project').toBe(expected);
    expect
      .soft(matches('code.getRepo', 'rep_' + 'A'.repeat(26)), label + ' unrelated project')
      .toBe(false);
  };
}

it('L20 §5.15: idle, plan completion and clear reach the open project without a Git edit', async () => {
  const t = await desktop();
  const { repoId, worktreeId } = await localCheckout(t, 'sha1');
  const { agent } = await t.chat('Plan feed');
  await t.load([done]);
  const { conversations, sessions, code } = t.client;
  const verify = observe(t, repoId);
  const {
    value: { id: conversationId },
  } = await conversations.create({ kind: 'session', agentIds: [agent.id], worktreeId });
  verify('create');
  await conversations.update({ id: conversationId, permissionMode: 'plan' });
  const after = observe(t, repoId);
  const {
    value: { runId },
  } = await sessions.send({ conversationId, text: 'Explain', uploadIds: [], delivery: 'queue' });
  await t.waitForRun(runId);
  after('run');
  const checkout = async () =>
    (await code.getRepo({ repoId })).worktrees.find((w) => w.id === worktreeId);
  expect(await checkout()).toMatchObject({ status: 'done' });
  const clear = observe(t, repoId);
  const {
    value: { sessionId },
  } = await sessions.clear({ conversationId });
  clear('clear');
  expect((await checkout())?.sessionIds).toContain(sessionId);
  const remove = observe(t, repoId);
  await conversations.delete({ id: conversationId });
  remove('delete');
  expect.soft((await checkout())?.sessionIds).not.toContain(sessionId);
  expect.soft((await checkout())?.status).toBe('idle');
});

it('L20 §5.15: a new pull changes the worktree projection without a local write', async () => {
  let sha = '';
  let status = 'running';
  const { app, code, repoId, git, tree } = await gitLabProject(desktop, 'sha256', (_, path) => {
    if (path === '/merge_requests') return Response.json([mergeRequest(sha)]);
    if (path === '/merge_requests/3')
      return Response.json({ ...mergeRequest(sha), head_pipeline: { id: 6, sha } });
    if (path === '/merge_requests/3/approvals')
      return Response.json({ approved: false, approved_by: [] });
    if (path === '/merge_requests/3/discussions') return Response.json([]);
    if (path === '/pipelines/6/jobs') return Response.json([{ id: 5, name: 'Test', status }]);
    return new Response(null, { status: 404 });
  });
  sha = await git('rev-parse', 'HEAD');
  const verify = observe(app, repoId);
  expect((await code.listPulls({ repoId, state: 'open' })).items).toMatchObject([{ number: 3 }]);
  verify('pull');
  const { worktrees } = await code.getRepo({ repoId });
  expect(worktrees.find((w) => w.id === tree.id)).toMatchObject({ pullRequestNumber: 3 });
  const detail = () => code.getPull({ repoId, number: 3 });
  const checks = async () =>
    (await code.getRepo({ repoId })).worktrees.find((w) => w.id === tree.id)?.checks;
  await detail();
  verify('running');
  expect(await checks()).toBe('pending');
  status = 'success';
  await detail();
  verify('success');
  expect(await checks()).toBe('passing');
  await detail();
  verify('unchanged', false);
});
