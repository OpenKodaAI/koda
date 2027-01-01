import { it, expect } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup, noThreads, caller, at, sha, pull } from './fixture';
import { row } from './protocol';
const fixture = setup(migratedTestDb, seedToolRun);
it('L20 AC 12: selected GitLab review never releases unrelated drafts or accepts a weaker state', async () => {
  let version = '19.6.0';
  const writes: unknown[] = [];
  const f = fixture(async (r, path) => {
    if (path.endsWith('/version')) return Response.json({ version });
    if (path.endsWith('/merge_requests/3'))
      return Response.json({
        iid: 3,
        sha,
        title: 'MR',
        state: 'opened',
        author: { username: 'alice' },
        source_branch: 'topic',
        target_branch: 'main',
        created_at: at,
        updated_at: at,
      });
    if (r.method === 'POST') {
      writes.push(await r.json());
      return Response.json({ reviewer_state: 'reviewed' });
    }
    return Response.json({ repository_object_format: 'sha1' });
  }, 'gitlab');
  const i = { ...f.subject, body: 'change', action: 'request-changes' as const };
  await expect(f.service.submitReview(i, caller)).rejects.toMatchObject({
    code: 'forge.action_unsupported',
  });
  expect(writes).toEqual([]);
  version = '19.7.0';
  await expect(f.service.submitReview(i, caller)).rejects.toMatchObject({
    code: 'forge.action_unsupported',
  });
  expect(writes).toEqual([{ ids: [], note: 'change', reviewer_state: 'requested_changes' }]);
});
it('L20 AC 12: account identity survives handle change', async () => {
  const f = fixture(() => Response.json({ ...pull, user: { login: 'old', id: 50 } }));
  f.target.userId = '50';
  await expect(
    f.service.submitReview({ ...f.subject, action: 'approve' }, caller),
  ).rejects.toMatchObject({ code: 'forge.cannot_review_own' });
  expect(f.send).toHaveBeenCalledTimes(1);
});
it('L20 AC 12: auto-merge preserves the viewed head and verifies GraphQL state', async () => {
  const writes: unknown[] = [];
  const f = fixture(async (r, path) => {
    if (path === '/graphql') {
      writes.push(await r.json());
      return Response.json({
        data: { enablePullRequestAutoMerge: { pullRequest: { autoMergeRequest: null } } },
      });
    }
    if (path.endsWith('/pulls')) return Response.json([pull]);
    if (path.endsWith('/pulls/3')) return Response.json({ ...pull, node_id: 'node' });
    return Response.json({ allow_auto_merge: true, allow_squash_merge: true });
  });
  await f.service.listPulls(f.list, caller);
  await expect(
    f.service.setAutoMerge({ ...f.subject, method: 'squash', enabled: true }, caller),
  ).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(writes).toMatchObject([
    { variables: { input: { expectedHeadOid: sha, mergeMethod: 'SQUASH' } } },
  ]);
});
it('L20 AC 13: review is read-only, submits the agent comment and refuses a thread outside the PR', async () => {
  const writes: unknown[] = [];
  const f = fixture(async (r, path) => {
    if (path.endsWith('/files'))
      return Response.json([{ filename: 'a', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }]);
    if (path.endsWith('/pulls/3')) return Response.json(pull);
    if (path === '/graphql')
      return Response.json({
        data: { repository: { pullRequest: { reviewThreads: noThreads } } },
      });
    if (r.method === 'POST') {
      const body = row(await r.json());
      writes.push(body);
      return Response.json({
        id: 12,
        commit_id: sha,
        state: 'COMMENTED',
        submitted_at: at,
        user: { login: 'bob' },
        body: body.body,
      });
    }
    return Response.json([]);
  });
  await f.service.requestReview({ ...f.subject, reviewer: { agentId: f.agentId } }, caller);
  expect(f.run.mock.calls[0]?.[0]).toMatchObject({ readOnly: true, purpose: 'review' });
  await expect(
    f.service.replyThread({ ...f.subject, threadId: 'unknown', body: 'x' }, caller),
  ).rejects.toMatchObject({ code: 'forge.not_found' });
  expect(writes).toEqual([{ event: 'COMMENT', commit_id: sha, body: 'review complete' }]);
});
it('L20 §5.10 passes one canonical issue to the work import port without changing remote assignees', async () => {
  const assigned: unknown[] = [];
  const f = fixture(
    (_, path) => (path.endsWith('/comments') ? Response.json([]) : Response.json(pull)),
    'github',
    {
      async assign(i) {
        assigned.push(i);
        return {
          taskId: 'tsk_01J00000000000000000000000',
          worktreeId: 'wtr_01J00000000000000000000000',
        };
      },
    },
  );
  const input = { ...f.subject, agentId: f.agentId };
  expect(await f.service.getIssue(f.subject, caller)).toMatchObject({ assignmentAvailable: true });
  expect(assigned).toEqual([]);
  await f.service.assignIssue(input, caller);
  expect(assigned).toEqual([
    {
      ...input,
      title: pull.title,
      url: 'https://github.com/org/project/issues/3',
      principal: caller.principal,
    },
  ]);
  expect(f.send.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
});
