import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, setup, sha } from './fixture';
import { agentFixture } from './agent-fixture';

const fixture = setup(migratedTestDb, seedToolRun);

it('L08 §4.1 / R3033: an accepted CI dispatch with a lost reply stays unknown on replay', async () => {
  let effects = 0;
  const f = agentFixture(
    fixture((r) => {
      if (r.method === 'GET') return Response.json({ object: { sha }, ref: 'refs/heads/topic' });
      effects++;
      throw new TypeError();
    }),
  );
  const action = { kind: 'ci_dispatch', workflow: 'test.yml', ref: 'topic', inputs: {} } as const;
  const p = await f.plan(action);
  for (const again of [false, true])
    await expect(p.perform(f.signal, () => {}, again)).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
  expect(effects).toBe(1);
});
it('L20 §5.9 / R3032: run identity and attempt are stable across job logs, reruns and cancellation', async () => {
  let active = false,
    attempt = 1;
  const job = { id: 9, name: 'build', status: 'completed', conclusion: 'failure' };
  const writes: string[] = [];
  const f = agentFixture(
    fixture((r, p) => {
      const v = {
        id: 1,
        name: 'CI',
        head_sha: sha,
        head_branch: 'topic',
        head_commit: { message: 'title' },
        event: 'push',
        run_attempt: attempt,
        status: active ? 'in_progress' : 'completed',
        conclusion: active ? null : 'failure',
        created_at: at,
      };
      if (p.endsWith('/runs')) return Response.json({ workflow_runs: [v] });
      if (p.endsWith('/runs/1')) return Response.json(v);
      if (p.endsWith('/jobs')) return Response.json({ jobs: [job] });
      if (p.endsWith('/jobs/9')) return Response.json(job);
      if (p.endsWith('/logs')) return new Response('build failed');
      if (r.method === 'POST') writes.push(p);
      return new Response(null, { status: 202 });
    }),
  );
  const list = { kind: 'ci_list', ref: 'topic' } as const;
  const card = { type: 'ci', repoId: f.repoId, pipelineId: '1' };
  expect((await f.run(list)).blocks).toEqual([card]);
  const logs = { kind: 'ci_logs', pipeline_id: '1' } as const;
  await expect(f.run({ ...logs, job_id: '2' })).rejects.toMatchObject({
    code: 'forge.log_unavailable',
  });
  expect(await f.run(logs)).toMatchObject({
    output: { jobs: [{ log: 'build failed' }] },
    blocks: [card],
  });
  const rerun = { kind: 'ci_rerun', pipeline_id: '1', failed_only: true } as const;
  const p = await f.plan(rerun);
  attempt = 2;
  await expect(p.perform(f.signal, () => {}, false)).rejects.toMatchObject({
    code: 'forge.head_changed',
  });
  expect(writes).toHaveLength(0);
  await f.run(rerun);
  await f.run({ ...rerun, failed_only: false });
  active = true;
  await f.run(list);
  await f.run({ kind: 'ci_cancel', pipeline_id: '1' });
  expect(writes).toEqual(
    ['rerun-failed-jobs', 'rerun', 'cancel'].map((s) => '/repos/org/project/actions/runs/1/' + s),
  );
});
function gitLabJobs(afterRetry?: 'advance' | 'change-job' | 'change-head' | 'change-branch') {
  const p = {
    id: 7,
    name: 'build',
    ref: 'topic',
    sha,
    source: 'push',
    status: 'failed',
    created_at: at,
    updated_at: at,
  };
  const failed = {
    id: 9,
    name: 'build',
    stage: 'test',
    status: 'failed',
    pipeline: { id: p.id, sha },
  };
  const cancelled = { ...failed, id: 10, name: 'tests', status: 'canceled' };
  const passed = { ...failed, id: 11, name: 'deploy', status: 'success' };
  const second = { ...failed, id: 12, name: 'lint' };
  const jobs = [failed, cancelled, passed];
  if (afterRetry) jobs.push(second);
  const current: { job: unknown } = { job: failed };
  const posts: string[] = [];
  const traces: string[] = [];
  const f = agentFixture(
    fixture((req, path) => {
      if (req.method === 'POST') {
        posts.push(path);
        if (afterRetry) {
          p.updated_at = '2040-01-01T00:00:00Z';
          p.status = 'running';
          passed.status = 'failed';
          if (afterRetry === 'change-job') second.status = 'success';
          if (afterRetry === 'change-head') p.sha = '2'.repeat(40);
          if (afterRetry === 'change-branch') p.ref = 'new';
        }
        return Response.json({ ...failed, id: 15, status: 'pending' });
      }
      if (path.endsWith('/pipelines')) return Response.json([p]);
      if (path.endsWith('/pipelines/7')) return Response.json(p);
      if (path.endsWith('/pipelines/7/jobs')) return Response.json(jobs);
      if (path.endsWith('/jobs/12')) return Response.json(second);
      if (path.endsWith('/jobs/9')) return Response.json(current.job);
      if (path.endsWith('/jobs/9/trace')) {
        traces.push(path);
        return new Response('build failed');
      }
      if (path.endsWith('/commits/' + sha)) return Response.json({ message: 'ready' });
      return Response.json({ path_with_namespace: 'org/project' });
    }, 'gitlab'),
  );
  return { f, current, failed, posts, traces };
}
it.each(['advance', 'change-job', 'change-head', 'change-branch'] as const)(
  'R4021: GitLab retries the exact failed jobs across %s',
  async (change) => {
    const { f, posts } = gitLabJobs(change);
    await f.run({ kind: 'ci_list' });
    const result = await f
      .run({ kind: 'ci_rerun', pipeline_id: '7', failed_only: true })
      .catch((e: unknown) => e);
    if (change === 'advance') {
      expect(result).toMatchObject({ output: { accepted: true } });
      expect(posts).toEqual([
        expect.stringMatching(/\/jobs\/9\/retry$/),
        expect.stringMatching(/\/jobs\/12\/retry$/),
      ]);
    } else {
      expect(result).toMatchObject({ code: 'run.outcome_unknown' });
      expect(posts).toEqual([expect.stringMatching(/\/jobs\/9\/retry$/)]);
    }
  },
);
it('L20 §5.9 / R3040: verify the GitLab job parent and commit before reading its trace', async () => {
  const { f, current, failed, traces } = gitLabJobs();
  const action = { kind: 'ci_logs', pipeline_id: '7', job_id: '9' } as const;
  for (const pipeline of [{ id: 3, sha }, { id: 7, sha: '2'.repeat(40) }, undefined]) {
    current.job = { ...failed, pipeline };
    await expect(f.run(action)).rejects.toMatchObject({ code: 'forge.log_unavailable' });
  }
  current.job = { ...failed, head_sha: '2'.repeat(40) };
  await expect(f.run(action)).rejects.toMatchObject({ code: 'forge.log_unavailable' });
  expect(traces).toHaveLength(0);
  current.job = failed;
  await expect(f.run(action)).resolves.toMatchObject({
    output: { jobs: [{ id: '9', log: 'build failed' }] },
  });
  expect(traces).toHaveLength(1);
});
it('L20 §5.9 / R3037: GitLab failed-only retries recheck each selected job and reject unsupported wider effects', async () => {
  const { f, current, failed, posts } = gitLabJobs();
  current.job = { ...failed, status: 'success' };
  await f.run({ kind: 'ci_list' });
  const action = { kind: 'ci_rerun', pipeline_id: '7', failed_only: true } as const;
  await expect(f.run({ ...action, failed_only: false })).rejects.toMatchObject({
    code: 'forge.action_unsupported',
  });
  await expect(f.run(action)).rejects.toMatchObject({ code: 'forge.head_changed' });
  current.job = { ...failed, pipeline: { id: 4, sha } };
  await expect(f.run(action)).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(posts).toHaveLength(0);
  current.job = failed;
  await expect(f.run(action)).resolves.toMatchObject({ output: { accepted: true } });
  expect(posts).toEqual([expect.stringMatching(/\/jobs\/9\/retry$/)]);
});
it('L08 §4.1 / R3039: equivalent inputs cannot submit an uncertain workflow or issue twice', async () => {
  const effects: string[] = [];
  const f = agentFixture(
    fixture((r, path) => {
      if (r.method === 'GET') return Response.json({ object: { sha }, ref: 'refs/heads/topic' });
      effects.push(path);
      throw new TypeError('lost after acceptance');
    }),
  );
  const dispatch = { kind: 'ci_dispatch', workflow: 'build.yml', ref: 'topic' } as const;
  for (const inputs of [
    { region: 'test', dry: true },
    { dry: true, region: 'test' },
  ]) {
    await expect(f.run({ ...dispatch, inputs })).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
  }
  const issue = { kind: 'issue_create', title: 'topic', body: 'test' } as const;
  for (const labels of [
    ['red', 'blue'],
    ['blue', 'red', 'blue'],
  ]) {
    await expect(f.run({ ...issue, labels })).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
  }
  expect(effects).toEqual([
    '/repos/org/project/actions/workflows/build.yml/dispatches',
    '/repos/org/project/issues',
  ]);
});
it('R3039: a prepared dispatch uses the approved workflow and parameters after the caller changes its input', async () => {
  const posts: unknown[] = [];
  const f = agentFixture(
    fixture(async (r, path) => {
      if (r.method === 'GET') return Response.json({ object: { sha }, ref: 'refs/heads/topic' });
      posts.push({ path, body: await r.json() });
      return new Response(null, { status: 204 });
    }),
  );
  const input = {
    kind: 'ci_dispatch' as const,
    workflow: 'check.yml',
    ref: 'topic',
    inputs: { dry: true },
  };
  const plan = await f.plan(input);
  input.workflow = 'different.yml';
  input.inputs.dry = false;
  await plan.perform(f.signal, () => {}, false);
  expect(posts).toEqual([
    {
      path: '/repos/org/project/actions/workflows/check.yml/dispatches',
      body: { ref: 'topic', inputs: { dry: true } },
    },
  ]);
});
