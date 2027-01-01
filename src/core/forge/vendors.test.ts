import { row } from './protocol';
import { it, expect } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup, caller, at, sha, pull } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);
const bitbucket = {
  id: 3,
  state: 'OPEN',
  draft: false,
  title: 'Test',
  description: 'Review',
  author: { nickname: 'alice' },
  source: {
    branch: { name: 'topic' },
    commit: { hash: sha },
    repository: { uuid: 'fork', full_name: 'org/fork' },
  },
  destination: {
    branch: { name: 'main', merge_strategies: ['squash'] },
    repository: { uuid: 'repo', full_name: 'org/project' },
  },
  created_on: at,
  updated_on: at,
};
it('L20 AC 21, 40, 42: Bitbucket Cloud resolves fork identity, rejects unsafe clone links, reads checks and jobs', async () => {
  let href = 'https://bitbucket.org/org/fork.git';
  const f = fixture((_, path) => {
    if (path.endsWith('/fork'))
      return Response.json({
        ...bitbucket.source.repository,
        links: { clone: [{ name: 'https', href }] },
      });
    if (path.endsWith('/pullrequests')) return Response.json({ values: [bitbucket] });
    if (path.endsWith('/pullrequests/3'))
      return Response.json({
        ...bitbucket,
        participants: [{ user: { nickname: 'bob' }, approved: true }],
      });
    if (path.endsWith('/pipelines/9'))
      return Response.json({
        uuid: '9',
        target: { ref_name: 'topic', commit: { hash: sha, message: 'title' } },
        trigger: { name: 'PUSH' },
        state: { name: 'IN_PROGRESS' },
        created_on: at,
      });
    if (path.endsWith('/steps'))
      return Response.json({
        values: [{ uuid: 'j', name: 'stage', state: { name: 'IN_PROGRESS' } }],
      });
    if (path.endsWith('/statuses'))
      return Response.json({ values: [{ key: 'test', state: 'SUCCESSFUL', updated_on: at }] });
    return Response.json({ values: [] });
  }, 'bitbucket');
  const signal = new AbortController().signal;
  expect((await f.service.listPulls(f.list, caller)).items).toHaveLength(1);
  expect((await f.service.getPull(f.subject, caller)).checks).toEqual([
    { name: 'test', status: 'success', id: 'status:test' },
  ]);
  expect(await f.projects.pullSource(f.repoId, 3, signal)).toEqual({
    source: 'fork',
    branch: 'topic',
    headSha: sha,
    cloneUrl: href,
  });
  href = 'https://other.example/org/fork.git';
  await expect(f.projects.pullSource(f.repoId, 3, signal)).rejects.toMatchObject({
    code: 'git.url_refused',
  });
  const p = await f.service.getPipeline({ repoId: f.repoId, pipelineId: '9' }, caller);
  expect(p.stages[0]?.jobs).toMatchObject([{ id: '9:j', name: 'stage', status: 'running' }]);
  expect((await f.service.listIssues({ repoId: f.repoId }, caller)).items).toEqual([]);
});
it('L20 AC 21: non-atomic merge requires consent and a fresh matching head, verifies the task then the pull', async () => {
  let reads = 0,
    changed = false,
    done = false;
  const f = fixture((r, path) => {
    if (path.endsWith('/merge') && r.method === 'POST')
      return new Response(null, { status: 202, headers: { location: r.url + '/task-status/7' } });
    if (path.endsWith('/task-status/7')) {
      done = true;
      return Response.json({ task_status: 'SUCCESS' });
    }
    if (path.endsWith('/pullrequests/3')) {
      reads++;
      return Response.json({
        ...bitbucket,
        state: done ? 'MERGED' : 'OPEN',
        source: {
          ...bitbucket.source,
          commit: { hash: changed && reads === 2 ? '2'.repeat(40) : sha },
        },
      });
    }
    return Response.json({ full_name: 'org/project' });
  }, 'bitbucket');
  const input = { ...f.subject, expectedHeadSha: sha, method: 'squash' as const };
  await expect(f.service.merge(input, caller)).rejects.toMatchObject({
    code: 'forge.head_changed',
  });
  changed = true;
  reads = 0;
  await expect(
    f.service.merge({ ...input, acceptNonAtomicHead: true }, caller),
  ).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(f.send.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
  changed = false;
  const m = await f.service.merge({ ...input, acceptNonAtomicHead: true }, caller);
  expect(done).toBe(true);
  expect(m.value.state).toBe('merged');
  expect(f.send.mock.calls.filter(([r]) => r.method === 'POST')).toHaveLength(1);
});
it('L20 AC 21: inline comment validates side and line and refuses weakened change request', async () => {
  const f = fixture(async (r, path) => {
    if (path.endsWith('/diffstat'))
      return Response.json({
        values: [{ new: { path: 'a' }, status: 'modified', lines_added: 1, lines_removed: 0 }],
      });
    if (path.endsWith('/diff'))
      return new Response('diff --git a/a b/a\n@@ -1 +1,2 @@\n first\n+next');
    if (path.endsWith('/comments'))
      return Response.json({
        ...row(await r.json()),
        id: 1,
        user: { nickname: 'alice' },
        created_on: at,
      });
    if (path.endsWith('/request-changes')) return Response.json({ approved: true });
    if (path.endsWith('/approve')) return Response.json({ approved: true });
    return Response.json({
      ...bitbucket,
      participants: [{ user: { nickname: 'bob' }, approved: true }],
    });
  }, 'bitbucket');
  const note = { ...f.subject, path: 'a', side: 'new' as const, line: 2, body: 'test' };
  expect((await f.service.addReviewComment(note, caller)).value.line).toBe(2);
  await expect(f.service.addReviewComment({ ...note, side: 'old' }, caller)).rejects.toMatchObject({
    code: 'forge.line_outdated',
  });
  await expect(
    f.service.submitReview({ ...f.subject, action: 'request-changes' }, caller),
  ).rejects.toMatchObject({ code: 'forge.action_unsupported' });
  await f.service.submitReview({ ...f.subject, action: 'approve' }, caller);
  expect(f.send.mock.calls.filter(([r]) => r.url.endsWith('/approve'))).toHaveLength(1);
});
it('L20 AC 1, 12: GitLab SHA-256 negotiation and selected inline notes survive partial publication', async () => {
  const hash = '7'.repeat(64);
  const mr = {
    iid: 3,
    sha: hash,
    diff_refs: { head_sha: hash, base_sha: hash, start_sha: hash },
    title: 'MR',
    state: 'opened',
    author: { username: 'alice' },
    source_branch: 'topic',
    target_branch: 'main',
    created_at: at,
    updated_at: at,
  };
  const writes: unknown[] = [];
  const f = fixture(async (r, path) => {
    if (path.endsWith('/merge_requests/3')) return Response.json(mr);
    if (path.endsWith('/diffs'))
      return Response.json([{ old_path: 'a', new_path: 'a', diff: '@@ -1 +1,2 @@\n a\n+b' }]);
    if (path.endsWith('/discussions')) {
      // The provider lists nothing new, so the unanswered note stays uncertain.
      if (r.method === 'GET') return Response.json([]);
      const input = row(await r.json());
      writes.push(input);
      return writes.length === 1
        ? Response.json({
            id: 'thread',
            notes: [{ ...input, id: 6, created_at: at, author: { username: 'bob' } }],
          })
        : new Response(null, { status: 503 });
    }
    return Response.json({ repository_object_format: 'sha256' });
  }, 'gitlab');
  await expect(
    f.projects.pullSource(f.repoId, 3, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'forge.object_format_mismatch' });
  f.target.format = 'sha256';
  const notes = ['first', 'second', 'unrelated'].map((body) => {
    const key = f.ids.next('rvn');
    f.db.conn
      .prepare(
        "insert into review_notes(id,scope,path,line,side,commit_sha,body,author_kind,created_at) values(?,?,'a',2,'new',?,?,'human',0)",
      )
      .run(key, 'pr:' + f.repoId + '#3', hash, body);
    return key;
  });
  const selected = { ...f.subject, action: 'approve' as const, notes: notes.slice(0, 2) };
  await expect(f.service.submitReview(selected, caller)).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  expect(writes).toMatchObject([
    { body: 'first', position: { new_line: 2, head_sha: hash } },
    { body: 'second' },
  ]);
  expect(
    f.db.conn.prepare('select body from review_notes where sent_at is not null').pluck().all(),
  ).toEqual(['first']);
  await expect(
    f.service.submitReview({ ...selected, notes: notes.slice(1, 2) }, caller),
  ).rejects.toMatchObject({ code: 'run.outcome_unknown' });
  expect(writes).toHaveLength(2);
});

it.each(['github', 'bitbucket'] as const)(
  'L20 §5.8: detect %s base movement before posting an inline comment',
  async (vendor) => {
    let base = sha;
    const f = fixture((r, path) => {
      if (r.method !== 'GET') return new Response(null, { status: 405 });
      if (path.endsWith('/files')) {
        base = '2'.repeat(40);
        return Response.json([
          { filename: 'a', status: 'modified', patch: '@@ -1 +1,2 @@\n first\n+next' },
        ]);
      }
      if (path.endsWith('/diff'))
        return new Response('diff --git a/a b/a\n@@ -1 +1,2 @@\n first\n+next');
      if (path.endsWith('/diffstat')) {
        base = '2'.repeat(40);
        return Response.json({
          values: [{ new: { path: 'a' }, status: 'modified', lines_added: 1, lines_removed: 0 }],
        });
      }
      return Response.json(
        vendor === 'github'
          ? { ...pull, base: { ...pull.base, sha: base } }
          : { ...bitbucket, destination: { ...bitbucket.destination, commit: { hash: base } } },
      );
    }, vendor);
    const note = { ...f.subject, path: 'a', side: 'new' as const, line: 2, body: 'test' };
    await expect(f.service.addReviewComment(note, caller)).rejects.toMatchObject({
      code: 'forge.head_changed',
    });
    expect(f.send.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
  },
);
