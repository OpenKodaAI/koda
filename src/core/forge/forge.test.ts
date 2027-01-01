import { it, expect } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup, noThreads, caller, pull, sha, at } from './fixture';
import { activeCodingSession } from '../engine';
const fixture = setup(migratedTestDb, seedToolRun, activeCodingSession);
it('L20 AC 11 sends validators, keeps 304 and blocks through reset and retry-after', async () => {
  let count = 0;
  const f = fixture((r) => {
    if (++count === 1)
      return Response.json([{ ...pull, variables: [{ value: 'private-fixture' }] }], {
        headers: { etag: 'v1' },
      });
    if (count === 2) {
      expect(r.headers.get('if-none-match')).toBe('v1');
      return new Response(null, {
        status: 304,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.ceil(f.clock.now() / 1000) + 10),
        },
      });
    }
    return new Response(null, { status: 429, headers: { 'retry-after': '30' } });
  });
  const first = await f.service.listPulls(f.list, caller);
  expect(first.items[0]?.number).toBe(3);
  expect(
    f.db.conn
      .prepare("select count(*) from forge_objects where payload_json like '%private-fixture%'")
      .pluck()
      .get(),
  ).toBe(0);
  expect(await f.service.listPulls(f.list, caller)).toEqual(first);
  expect(f.projects.status(f.repoId).state).toBe('rate-limited');
  expect(await f.service.listPulls(f.list, caller)).toEqual(first);
  expect(count).toBe(2);
  f.clock.advance(11000);
  await f.service.listPulls(f.list, caller);
  f.clock.advance(29000);
  await f.service.listPulls(f.list, caller);
  expect(count).toBe(3);
});
it('L20 AC 30 and L20 AC 36 update sync jobs, notify once per transition and remove pull search documents', async () => {
  let offline = true;
  const f = fixture(() => (offline ? new Response(null, { status: 503 }) : Response.json([pull])));
  const changes: string[] = [];
  f.domainBus.on('sync_job.changed', () =>
    changes.push(String(f.db.conn.prepare('select state from sync_jobs').pluck().get())),
  );
  await expect(f.service.listPulls(f.list, caller)).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  offline = false;
  f.clock.advance(30001);
  await f.service.listPulls(f.list, caller);
  expect(changes).toEqual(['running', 'failing', 'running', 'idle']);
  const [id] = f.search.entityIds();
  expect(f.search.document(String(id))?.title).toContain('topic');
  f.db.conn.prepare('delete from repos').run();
  expect(f.search.document(String(id))).toBeNull();
});
it('L20 AC 12 refuses changed heads and own approval before any write', async () => {
  const f = fixture(() => Response.json(pull));
  f.target.handle = 'alice';
  await expect(
    f.service.merge({ ...f.subject, method: 'merge', expectedHeadSha: '2'.repeat(40) }, caller),
  ).rejects.toMatchObject({ code: 'forge.head_changed' });
  await expect(
    f.service.submitReview({ ...f.subject, action: 'approve' }, caller),
  ).rejects.toMatchObject({ code: 'forge.cannot_review_own' });
  expect(f.send.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
});
it('L20 AC 31, 37, 45: poll and verified hook share vendor keys, close remains distinct from merge', async () => {
  let value = { ...pull, merged: false };
  const f = fixture((req, path) => {
    if (path.endsWith('/hooks')) return new Response(null, { status: 403 });
    if (req.method === 'PATCH')
      value = { ...value, state: 'closed', updated_at: '2026-01-01T01:00:00Z' };
    return Response.json(path.endsWith('/pulls') ? [value] : value);
  });
  const { repoId } = f;
  const events = () =>
    f.db.conn.prepare("select name from events where name like 'pr.%' order by seq").pluck().all();
  await f.service.listPulls(f.list, caller);
  await f.service.listPulls(f.list, caller);
  expect(events()).toEqual(['pr.opened']);
  await f.service.updatePull({ ...f.subject, state: 'closed' }, caller);
  expect(events()).toContain('pr.closed');
  value = { ...value, merged: true, updated_at: '2026-01-01T02:00:00Z' };
  const watched = {
    source: 'github',
    accountId: f.target.accountId,
    resource: `repo:${repoId}`,
  };
  const { signal } = new AbortController();
  const delivery = {
    id: 'd1',
    headers: { 'x-github-event': 'pull_request' },
    body: { action: 'closed', pull_request: { number: 3, merged: true } },
    cursor: JSON.stringify({ seq: 0, since: Date.parse('2025-12-31T00:00:00Z') }),
  };
  const told = await f.events.source.ingest(watched, delivery, signal);
  expect(told.at(-1)).toMatchObject({
    kind: 'occurrence',
    event: 'pull_request.merged',
    fields: { author: 'alice', base: 'main' },
  });
  await f.events.poll(repoId, 'pulls');
  expect(events().filter((n) => n === 'pr.merged')).toHaveLength(1);
  await expect(
    f.events.source.registerHook?.(
      watched,
      { url: 'https://receiver.example/hook', secretRef: 'secret://sec_1', events: [] },
      signal,
    ),
  ).rejects.toMatchObject({ code: 'forge.hook_permission' });
});
it('L20 §3.3: unknown totals stay unknown and GitLab links always use the configured origin', async () => {
  const f = fixture(
    (_, path) =>
      path.endsWith('/issues')
        ? Response.json([{ ...pull, iid: 3, web_url: 'https://invalid.example/resource' }])
        : Response.json({}),
    'gitlab',
  );
  const list = await f.service.listIssues({ repoId: f.repoId }, caller);
  expect(list.items[0]).toMatchObject({
    url: 'https://gitlab.com/org/project/-/issues/3',
    commentCount: null,
  });
});
it('L20 AC 31: issue labels change at same state, exclude PRs and require task producer', async () => {
  let label = 'a';
  const f = fixture(() =>
    Response.json([
      { ...pull, pull_request: {} },
      {
        ...pull,
        number: 4,
        comments: 61,
        html_url: 'https://unrelated.invalid/redirect',
        updated_at: label === 'a' ? at : '2026-01-01T01:00:00Z',
        labels: [{ name: label, color: 'ff0000' }],
      },
    ]),
  );
  const items = await f.service.listIssues({ repoId: f.repoId }, caller);
  expect(items.items).toHaveLength(1);
  expect(items.items[0]).toMatchObject({
    url: 'https://github.com/org/project/issues/4',
    commentCount: 61,
  });
  expect(items.items[0]?.labels[0]?.hue).toBeCloseTo(29.23, 1);
  label = 'b';
  await f.events.poll(f.repoId, 'issues');
  expect(
    f.db.conn.prepare("select count(*) from events where name='issue.updated'").pluck().get(),
  ).toBe(1);
  await expect(
    f.service.assignIssue({ ...f.subject, agentId: f.agentId }, caller),
  ).rejects.toMatchObject({ code: 'forge.action_unsupported' });
  expect(f.send).toHaveBeenCalledTimes(2);
});
it('L20 AC 11: rejects cross-resource pages, cycles and changed accounts before storing responses', async () => {
  let next = 'https://api.github.com/repos/other/project/pulls?page=2';
  const f = fixture(() =>
    Response.json([pull], { headers: { link: '<' + next + '>; rel="next"' } }),
  );
  await expect(f.service.listPulls(f.list, caller)).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(f.send).toHaveBeenCalledTimes(1);
  next =
    'https://api.github.com/repos/org/project/pulls?state=open&sort=updated&direction=desc&per_page=100';
  await expect(f.service.listPulls(f.list, caller)).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  f.send.mockImplementationOnce(async () => {
    f.target.accountId = f.ids.next('acc');
    return Response.json([pull]);
  });
  await expect(f.service.listPulls(f.list, caller)).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  expect([...f.search.entityIds()]).toEqual([]);
});
it('L20 AC 12: enterprise merge uses approved head and method, never repeats uncertain writes', async () => {
  const writes: unknown[] = [];
  const f = fixture(async (r, path) => {
    if (r.method === 'PUT') {
      writes.push(await r.json());
      throw new TypeError('peer disconnected');
    }
    return Response.json(path.endsWith('/pulls/3') ? pull : { allow_squash_merge: true });
  });
  f.target.host = 'git.example:8443';
  await expect(
    f.service.merge({ ...f.subject, method: 'merge', expectedHeadSha: sha }, caller),
  ).rejects.toMatchObject({ code: 'forge.method_not_allowed' });
  await expect(
    f.service.merge({ ...f.subject, method: 'squash', expectedHeadSha: sha }, caller),
  ).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(writes).toEqual([{ sha, merge_method: 'squash' }]);
  expect(
    f.send.mock.calls.every(([r]) =>
      r.url.startsWith('https://git.example:8443/api/v3/repos/org/project'),
    ),
  ).toBe(true);
});
it('L20 AC 31: a lost create response reconciles exactly one authored pull without a second POST', async () => {
  const f = fixture((r, path) => {
    if (r.method === 'POST') throw new TypeError('lost');
    if (path.endsWith('/pulls')) return Response.json([{ ...pull, user: { login: 'bob' } }]);
    return Response.json({ default_branch: 'main' });
  });
  const worktreeId = f.ids.next('wtr');
  f.db.conn
    .prepare(
      "insert into worktrees(id,repo_id,name,path,branch,base_branch,state,created_at,updated_at) values(?,?,'topic','/checkout','topic','main','ready',0,0)",
    )
    .run(worktreeId, f.repoId);
  f.db.conn
    .prepare(
      "update conversations set worktree_id=?,kind='session',active_session_id=(select id from sessions limit 1)",
    )
    .run(worktreeId);
  const input = { worktreeId, title: pull.title, body: '' };
  await expect(f.service.createPull(input, caller)).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  const created = await f.service.createPull(input, caller);
  expect(created.value.author).toMatchObject({ kind: 'agent', agentId: f.agentId });
  expect(f.send.mock.calls.filter(([r]) => r.method === 'POST')).toHaveLength(1);
  expect(
    f.db.conn
      .prepare("select json_extract(payload,'$.createdByKoda') from events where name='pr.opened'")
      .pluck()
      .get(),
  ).toBe(1);
});
it('L20 AC 11: visible references share timer, stop on last close, and do not bypass rate limits', async () => {
  const f = fixture((_, path) =>
    path.endsWith('/runs') ? Response.json({ workflow_runs: [] }) : Response.json([]),
  );
  const a = f.visible(f.repoId),
    b = f.visible(f.repoId);
  a();
  f.clock.advance(60000);
  expect(f.send).not.toHaveBeenCalled();
  f.start();
  f.clock.advance(10000);
  await expect.poll(() => f.send.mock.calls.length).toBe(3);
  b();
  f.clock.advance(60000);
  await f.close();
  expect(f.send).toHaveBeenCalledTimes(3);
});
it('L20 AC 31: checks, reviewer requests and vendor review identities survive repeated detail reads', async () => {
  let passing = false;
  const f = fixture((_, path) => {
    if (path.endsWith('/pulls/3'))
      return Response.json({
        ...pull,
        requested_reviewers: passing ? [{ login: 'a' }, { login: 'b' }] : [{ login: 'a' }],
      });
    if (path === '/graphql')
      return Response.json({
        data: {
          repository: { pullRequest: { reviewDecision: 'APPROVED', reviewThreads: noThreads } },
        },
      });
    if (path.endsWith('/check-runs'))
      return Response.json({
        check_runs: [
          {
            id: 1,
            name: 'test',
            conclusion: passing ? 'success' : 'failure',
            completed_at: passing ? '2026-01-01T01:00:00Z' : at,
          },
        ],
      });
    if (path.endsWith('/reviews'))
      return Response.json([
        { id: 5, user: { login: 'carol' }, state: 'APPROVED', submitted_at: at },
      ]);
    return Response.json([]);
  });
  const first = await f.service.getPull(f.subject, caller);
  expect(first).toMatchObject({ fixAgentId: f.agentId, commentCount: 1 });
  f.db.conn.prepare('update repos set ci_agent_id=null').run();
  expect((await f.service.getPull(f.subject, caller)).fixAgentId).toBeUndefined();
  passing = true;
  await f.service.getPull(f.subject, caller);
  await f.service.getPull(f.subject, caller);
  const count = (name: string) =>
    f.db.conn.prepare('select count(*) from events where name=?').pluck().get(name);
  expect(count('checks.completed')).toBe(2);
  expect(count('pr.review_requested')).toBe(2);
  expect(count('pr.review_submitted')).toBe(1);
});
