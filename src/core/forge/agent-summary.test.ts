import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, noThreads, pull, setup, sha } from './fixture';
import { agentFixture } from './agent-fixture';

const fixture = setup(migratedTestDb, seedToolRun);
it.each(['summary', 'new-head', 'new-target', 'empty-detail'])(
  'R4025: preserve scoped GitLab discussion and checks only across a matching summary (%s)',
  async (refresh) => {
    const mr = {
      iid: 3,
      sha,
      title: 'MR',
      state: 'opened',
      author: { username: 'alice' },
      source_branch: 'topic',
      target_branch: 'main',
      created_at: at,
      updated_at: at,
    };
    const root = { id: 5, body: 'question', author: { username: 'alice' }, created_at: at };
    const threads = ['thread', 'second', 'third', 'fourth'].map((id, index) => ({
      id,
      notes: [{ ...root, id: root.id + index }],
    }));
    const writes: unknown[] = [];
    let empty = false;
    const f = agentFixture(
      fixture(async (r, p) => {
        if (p.endsWith('/merge_requests')) return Response.json([mr]);
        if (p.endsWith('/merge_requests/3'))
          return Response.json({ ...mr, head_pipeline: { id: 7, sha } });
        if (p.endsWith('/pipelines/7/jobs'))
          return Response.json(empty ? [] : [{ id: 9, name: 'test', status: 'failed' }]);
        if (p.endsWith('/discussions')) return Response.json(empty ? [] : threads);
        if (p.endsWith('/approvals')) return Response.json({ approved: true });
        if (r.method === 'POST' && p.endsWith('/discussions/thread/notes')) {
          writes.push(await r.json());
          return Response.json({ ...root, id: 10, body: 'answer', author: { username: 'bob' } });
        }
        return Response.json({});
      }, 'gitlab'),
    );
    await f.run({ kind: 'pr_get', number: 3 });
    if (refresh === 'new-head') mr.sha = '3'.repeat(40);
    if (refresh === 'new-target') mr.target_branch = 'stable';
    if (refresh === 'empty-detail') {
      empty = true;
      await f.run({ kind: 'pr_get', number: 3 });
    } else {
      const listed = await f.run({ kind: 'pr_list', state: 'open' });
      if (refresh === 'summary')
        expect(listed.output).toMatchObject({
          items: [
            {
              commentCount: 4,
              comments: [{ threadId: 'second' }, { threadId: 'third' }, { threadId: 'fourth' }],
              checks: [{ id: '9' }],
            },
          ],
        });
    }
    const checks = (await f.service.listPulls({ ...f.list, state: 'all', cacheOnly: true }, caller))
      .items[0]?.checks;
    const reply = await f
      .run({ kind: 'pr_reply', thread_id: 'thread', body: 'answer' })
      .catch((e: unknown) => e);
    if (refresh === 'summary') {
      expect(reply).toMatchObject({ output: { accepted: true } });
      expect(writes).toEqual([{ body: 'answer' }]);
      expect(checks).toMatchObject([{ id: '9', status: 'failure' }]);
    } else {
      expect(reply).toMatchObject({ code: 'forge.not_found' });
      expect(writes).toHaveLength(0);
      expect(checks).toEqual([]);
    }
  },
);

it.each([2, 50])('R4029: preserve a confirmed review beside %i earlier comments', async (count) => {
  const old = Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    user: { login: 'alice' },
    created_at: at,
    body: 'note',
  }));
  const f = fixture((r, path) => {
    if (path.endsWith('/pulls/3')) return Response.json(pull);
    if (path.endsWith('/pulls')) return Response.json([pull]);
    if (path.endsWith('/pulls/3/comments')) return Response.json(old);
    if (path === '/graphql')
      return Response.json({ data: { repository: { pullRequest: { reviewThreads: noThreads } } } });
    if (path.endsWith('/check-runs'))
      return Response.json({ check_runs: [{ id: 1, name: 'build', status: 'queued' }] });
    if (path.endsWith('/reviews') && r.method === 'POST')
      return Response.json({
        id: count,
        commit_id: sha,
        user: { login: 'bob' },
        state: 'APPROVED',
        submitted_at: at,
      });
    return Response.json([]);
  });
  await f.service.getPull(f.subject, caller);
  const { value } = await f.service.submitReview({ ...f.subject, action: 'approve' }, caller);
  expect(value.comments).toMatchObject([{ id: String(count), review: 'approved' }]);
  const cached = () => f.service.listPulls({ ...f.list, state: 'all', cacheOnly: true }, caller);
  const events = () =>
    f.db.conn.prepare("select count(*) from events where name='pr.review_submitted'").pluck().get();
  expect(events()).toBe(1);
  const preview = {
    commentCount: count + 1,
    checks: [{ status: 'queued' }],
    comments: [
      { id: String(count - 1), author: { name: 'alice' } },
      { id: String(count), author: { name: 'alice' } },
      { id: String(count), author: { name: 'bob' }, review: 'approved' },
    ],
  };
  expect((await cached()).items[0]).toMatchObject(preview);
  expect((await f.service.listPulls(f.list, caller)).items[0]).toMatchObject(preview);
  expect(
    f.db.conn
      .prepare(
        "select json_array_length(payload_json,'$.comments') from forge_objects where kind='pull'",
      )
      .pluck()
      .get(),
  ).toBe(Math.min(count + 1, 50));
  expect(events()).toBe(1);
});
