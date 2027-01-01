import { it, expect } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup, noThreads, caller, at, sha, pull } from './fixture';
import { stages } from './workflow';
const fixture = setup(migratedTestDb, seedToolRun);
const run = {
  id: 1,
  name: 'CI',
  head_sha: sha,
  head_branch: 'main',
  head_commit: { message: 'title' },
  event: 'push',
  run_attempt: 1,
  status: 'completed',
  conclusion: 'failure',
  created_at: at,
};
const jobs = ['build', 'test', 'deploy (a)', 'deploy (b)', 'deploy (c)'].map((name, i) => ({
  id: i + 1,
  name,
  status: 'completed',
  conclusion: 'failure',
}));
it('L20 §5.9: reports live steps and discards untrusted links', async () => {
  const f = fixture((_, path) => {
    if (path.endsWith('/jobs'))
      return Response.json({
        jobs: [
          {
            id: 4,
            name: 'unit',
            status: 'in_progress',
            steps: [
              { name: 'setup', conclusion: 'success' },
              { name: 'test', status: 'in_progress' },
            ],
          },
        ],
      });
    return Response.json({ ...run, path: '../unverified', html_url: 'https://invalid.example' });
  });
  const i = { repoId: f.repoId, pipelineId: '1' };
  const p = await f.service.getPipeline(i, caller);
  expect(p.workflowUrl).toBeUndefined();
  expect(p.stages[0]?.jobs[0]?.steps).toEqual([
    { name: 'setup', status: 'success' },
    { name: 'test', status: 'running' },
  ]);
});
it('L20 AC 16: matrix dependency layers, cycles, custom tags, oversized input, nesting and aliases', () => {
  const yaml =
    'jobs:\n  build: {}\n  test: {needs: build}\n  deploy: {needs: test, strategy: {matrix: {os: [a,b,c]}}}';
  const layers = stages(
    yaml,
    jobs.map((j) => ({ id: String(j.id), name: j.name, status: 'failure' })),
  );
  expect(layers.map((s) => s.name)).toEqual(['build', 'test', 'Stage 3']);
  expect(layers[2]?.jobs).toHaveLength(3);
  for (const bad of [
    'jobs: {a: {needs: a}}',
    'jobs: {a: {needs: missing}}',
    '!unknown foo',
    'x'.repeat(600 * 1024),
    'x: ' + '['.repeat(70) + 'a' + ']'.repeat(70) + '\njobs: {a: {}}',
    'a: &a [a]\nx: [' + '*a,'.repeat(120) + ']\njobs: {a: {}}',
  ]) {
    expect(() => stages(bad, [{ id: '1', name: 'a', status: 'failure' }])).toThrow();
  }
});
it('L20 AC 14, 15: log tails, untrusted message, read-only explanation, one run per attempt', async () => {
  const f = fixture((r, path) => {
    if (path.endsWith('/jobs')) return Response.json({ jobs });
    if (path.endsWith('/logs'))
      return new Response(null, {
        status: 302,
        headers: { location: 'https://logs.blob.core.windows.net/fixture' },
      });
    if (path.endsWith('/fixture')) {
      expect(r.headers.has('authorization')).toBe(false);
      return new Response('é'.repeat(22000));
    }
    if (path.includes('/actions/jobs/'))
      return Response.json(jobs[Number(path.split('/').at(-1)) - 1]);
    return Response.json(run);
  });
  const i = { repoId: f.repoId, pipelineId: '1' };
  await f.service.fixChecks({ ...i, checkIds: ['1', '2', '3', '4', '5'] }, caller);
  const request = f.run.mock.calls[0]?.[0];
  expect(request?.purpose).toBe('fix');
  const tails = JSON.parse(request?.untrusted ?? '[]') as { log: string }[];
  expect(tails.map((t) => Buffer.byteLength(t.log))).toEqual([16384, 16384, 16384, 16384]);
  const a = await f.service.explainFailure(i, caller);
  const b = await f.service.explainFailure(i, caller);
  expect(a.value).toEqual(b.value);
  await expect
    .poll(() => f.db.conn.prepare('select state from pipeline_explanations').pluck().get())
    .toBe('done');
  expect(f.run).toHaveBeenCalledTimes(2);
  expect(f.run.mock.calls[1]?.[0]).toMatchObject({
    purpose: 'explain-failure',
    readOnly: true,
    ephemeral: true,
  });
  expect((await f.service.getPipeline(i, caller)).failureSummary).toBe('explain-failure complete');
  const iterator = await f.service.explanation(a.value, caller);
  expect((await iterator.next()).value).toMatchObject({
    items: [{ state: 'done', summaryDelta: 'explain-failure complete' }],
  });
});
it('L20 AC 13: a single message includes the selected quoted inline body and three lines', async () => {
  const f = fixture((_, path) => {
    if (path.endsWith('/files'))
      return Response.json([
        { filename: 'a', status: 'modified', patch: '@@ -1,2 +1,3 @@\n one\n+two\n three' },
      ]);
    if (path.endsWith('/pulls/3/comments'))
      return Response.json([
        {
          id: 9,
          path: 'a',
          line: 2,
          side: 'RIGHT',
          created_at: at,
          user: pull.user,
          body: 'review',
        },
      ]);
    if (path === '/graphql')
      return Response.json({
        data: { repository: { pullRequest: { reviewThreads: noThreads } } },
      });
    if (path.endsWith('/pulls/3')) return Response.json(pull);
    return Response.json([]);
  });
  const send = () =>
    f.service.sendCommentsToAgent({ ...f.subject, commentIds: ['9', '9'] }, caller);
  const assign = f.db.conn.prepare('update repos set reviewer_agent_id=? where id=?');
  assign.run(null, f.repoId);
  await expect(send()).rejects.toMatchObject({ code: 'code.no_session' });
  expect(f.run).not.toHaveBeenCalled();
  assign.run(f.agentId, f.repoId);
  await send();
  expect(f.run).toHaveBeenCalledTimes(1);
  expect(JSON.parse(f.run.mock.calls[0]?.[0].untrusted ?? '[]')).toEqual([
    { path: 'a', line: 2, side: 'new', body: 'review', codeContext: ['one', 'two', 'three'] },
  ]);
});
it('L20 AC 13: local PR notes require the original head and carry the current context', async () => {
  const f = fixture((_, path) =>
    path.endsWith('/files')
      ? Response.json([
          { filename: 'a', status: 'modified', patch: '@@ -1,2 +1,3 @@\n one\n+two\n three' },
        ])
      : Response.json(pull),
  );
  const note = { path: 'a', line: 2, side: 'new', body: 'local', commitSha: sha };
  await expect(
    f.sendNotes(f.repoId, 3, [{ ...note, commitSha: '2'.repeat(40) }], caller),
  ).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(f.run).not.toHaveBeenCalled();
  const send = () => f.sendNotes(f.repoId, 3, [note], caller);
  await send();
  f.db.conn.prepare('update repos set reviewer_agent_id=null where id=?').run(f.repoId);
  await expect(send()).rejects.toMatchObject({ code: 'code.no_session' });
  expect(f.run).toHaveBeenCalledOnce();
  expect(JSON.parse(f.run.mock.calls[0]![0].untrusted)).toEqual([
    { path: 'a', line: 2, side: 'new', body: 'local', codeContext: ['one', 'two', 'three'] },
  ]);
});
it('L20 AC 14: GitLab trace resumes in raw bytes, strips ANSI, stops after terminal state', async () => {
  const f = fixture(
    (_, path) =>
      path.endsWith('/trace')
        ? new Response('é\x1b[31mred\x1b[0m')
        : Response.json({ id: 1, status: 'failed' }),
    'gitlab',
  );
  const iterator = await f.service.jobLog({ repoId: f.repoId, jobId: '1', after: 2 }, caller);
  expect((await iterator.next()).value).toMatchObject({
    items: [{ offset: 2, text: 'red' }],
    cursor: 14,
  });
  expect((await iterator.next()).value).toMatchObject({ items: [{ done: true }] });
});
it('L20 AC 15: changed account or attempt cannot replay a previous explanation', async () => {
  let attempt = 1;
  const f = fixture((_, path) => {
    if (path.endsWith('/jobs')) return Response.json({ jobs: [jobs[0]] });
    if (path.endsWith('/logs')) return new Response('failed');
    if (path.includes('/actions/jobs/')) return Response.json(jobs[0]);
    return Response.json({ ...run, run_attempt: attempt });
  });
  const i = { repoId: f.repoId, pipelineId: '1' };
  const a = await f.service.explainFailure(i, caller);
  await expect
    .poll(() => f.db.conn.prepare('select state from pipeline_explanations').pluck().get())
    .toBe('done');
  async function cached() {
    const stop = f.visible(f.repoId);
    const count = f.send.mock.calls.length;
    try {
      const { items } = await f.service.listPipelines({ repoId: f.repoId }, caller);
      expect(f.send).toHaveBeenCalledTimes(count);
      return items[0];
    } finally {
      stop();
    }
  }
  const original = await f.service.getPipeline(i, caller);
  expect(await cached()).toEqual(original);
  expect(original.attemptKey).toMatch(/^[a-f0-9]{64}$/);
  expect(original).not.toHaveProperty('attempt');
  expect((await f.service.getPipeline(i, caller)).attemptKey).toBe(original.attemptKey);
  const id = f.target.accountId;
  f.target.accountId = f.ids.next('acc');
  const other = await f.service.getPipeline(i, caller);
  expect(await cached()).toEqual(other);
  expect(other.failureSummary).toBeUndefined();
  expect(other.attemptKey).not.toBe(original.attemptKey);
  const iterator = await f.service.explanation(a.value, caller);
  await expect(iterator.next()).rejects.toMatchObject({ code: 'forge.not_found' });
  f.target.accountId = id;
  expect(await cached()).toEqual(original);
  expect((await f.service.getPipeline(i, caller)).attemptKey).toBe(original.attemptKey);
  attempt++;
  const retried = await f.service.getPipeline(i, caller);
  expect(await cached()).toEqual(retried);
  expect(retried.failureSummary).toBeUndefined();
  expect(retried.attemptKey).not.toBe(original.attemptKey);
  expect(retried).toMatchObject({ startedAt: original.startedAt, stages: original.stages });
  const b = await f.service.explainFailure(i, caller);
  expect(a.value).not.toEqual(b.value);
});
it('L20 AC 14: running GitHub logs and unrelated check mappings fail before a download', async () => {
  const f = fixture((_, path) =>
    path.includes('/check-runs/')
      ? Response.json({
          id: 9,
          details_url: 'https://github.com/other/repo/actions/runs/1/job/4',
          head_sha: sha,
        })
      : Response.json({ id: 4, status: 'in_progress' }),
  );
  for (const jobId of ['4', 'check:9', 'status:9']) {
    const stream = await f.service.jobLog({ repoId: f.repoId, jobId }, caller);
    await expect(stream.next()).rejects.toMatchObject({ code: 'forge.log_unavailable' });
  }
  expect(f.send).toHaveBeenCalledTimes(2);
});

it('L20 §5.9 / R4049: failed-only retries on GitHub target the selected job or check, never a run with that number', async () => {
  const writes: string[] = [];
  const state: Record<string, object> = {
    '/actions/jobs/7': { status: 'completed', conclusion: 'failure' },
    '/actions/jobs/8': { status: 'completed', conclusion: 'success' },
    '/check-runs/9': { status: 'completed', conclusion: 'failure' },
    '/check-runs/10': { status: 'in_progress', conclusion: null },
  };
  const f = fixture((r, path) => {
    const at = path.replace('/repos/org/project', '');
    if (r.method === 'POST') {
      writes.push(at);
      return new Response(null, { status: 201 });
    }
    const found = state[at];
    return found
      ? Response.json({ id: Number(at.split('/').at(-1)), ...found })
      : new Response(null, { status: 404 });
  });
  const retry = (ids: string[], failedOnly: boolean) =>
    f.service.rerunChecks({ repoId: f.repoId, ids, failedOnly }, caller);

  await retry(['7', '8', 'check:9', 'check:10'], true);
  expect(writes.splice(0)).toEqual(['/actions/jobs/7/rerun', '/check-runs/9/rerequest']);
  await retry(['8', 'check:10'], false);
  expect(writes.splice(0)).toEqual(['/actions/jobs/8/rerun', '/check-runs/10/rerequest']);
  await retry(['run:7'], true);
  await retry(['run:7'], false);
  expect(writes).toEqual(['/actions/runs/7/rerun-failed-jobs', '/actions/runs/7/rerun']);
});
it('L20 §5.9 / R4049: a failed-only retry checks that the answer describes the requested job', async () => {
  const writes: string[] = [];
  const f = fixture((r, path) => {
    if (r.method === 'POST') writes.push(path);
    return Response.json({ id: 8, status: 'completed', conclusion: 'failure' });
  });
  await expect(
    f.service.rerunChecks({ repoId: f.repoId, ids: ['7'], failedOnly: true }, caller),
  ).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(writes).toEqual([]);
});

it('L20 §5.9 / R4049: GitLab refuses GitHub run and check ids instead of retrying a job with that number', async () => {
  const f = fixture(() => Response.json({ id: 7, status: 'failed' }), 'gitlab');
  for (const id of ['run:7', 'check:7'])
    await expect(
      f.service.rerunChecks({ repoId: f.repoId, ids: [id], failedOnly: false }, caller),
    ).rejects.toMatchObject({ code: 'forge.action_unsupported' });
  expect(f.send).not.toHaveBeenCalled();
});
