import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { caller, setup, sha } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);

type Job = { id: number; status: string };
/** A GitLab pipeline whose list holds the latest attempt of each job. */
function gitlab(latest: Job[], older: Job[] = [], answer: (id: string) => Response = accepted) {
  const posts: string[] = [];
  const parent = { pipeline: { id: 4, sha } };
  const f = fixture((r, path) => {
    const id = /\/jobs\/(\d+)/.exec(path)?.[1] ?? '';
    if (r.method === 'POST') {
      posts.push(id);
      return answer(id);
    }
    if (path.endsWith('/pipelines/4/jobs')) return Response.json(latest);
    const job = [...latest, ...older].find((v) => String(v.id) === id);
    if (job) return Response.json({ ...job, name: 'job', ...parent });
    return Response.json(path.endsWith('/pipelines') ? [] : { path_with_namespace: 'org/project' });
  }, 'gitlab');
  const retry = (ids: string[], failedOnly = false) =>
    f.service.rerunChecks({ repoId: f.repoId, ids, failedOnly }, caller);
  return { f, posts, retry };
}
const accepted = () => Response.json({ id: 99, status: 'pending' }, { status: 201 });

it('L20 §5.9 / R4073: GitLab "re-run all" retries only the jobs that GitLab can retry', async () => {
  const { posts, retry } = gitlab(
    [
      { id: 11, status: 'success' },
      { id: 12, status: 'failed' },
      { id: 13, status: 'skipped' },
      { id: 14, status: 'manual' },
      { id: 15, status: 'canceled' },
    ],
    [{ id: 10, status: 'failed' }],
  );
  // The screen still shows job 10, which job 12 replaced.
  await retry(['10', '11', '12', '13', '14', '15']);
  expect(posts).toEqual(['11', '12', '15']);
  posts.length = 0;
  await retry(['10', '11', '12', '15'], true);
  expect(posts).toEqual(['12']);
});
it('L20 §5.9 / R4073: a GitLab pipeline without a retryable job is refused before any request', async () => {
  const { posts, retry } = gitlab([
    { id: 13, status: 'skipped' },
    { id: 14, status: 'running' },
  ]);
  await expect(retry(['13', '14'])).rejects.toMatchObject({ code: 'forge.action_unsupported' });
  expect(posts).toEqual([]);
});
it('L20 §5.9 / R4073: a refusal after the first retry reports what was started', async () => {
  const jobs = [11, 12, 13].map((id) => ({ id, status: 'failed' }));
  let refuse = true;
  const { posts, retry } = gitlab(jobs, [], (id) =>
    refuse && id === '12' ? new Response(null, { status: 403 }) : accepted(),
  );
  await expect(retry(['11', '12', '13'])).rejects.toMatchObject({
    code: 'forge.action_unsupported',
    messageRef: { params: { context: 'partial', done: 1, total: 3 } },
  });
  // The confirmed retry left no receipt, so it can be repeated later.
  refuse = false;
  await retry(['11', '12', '13']);
  expect(posts).toEqual(['11', '12', '11', '12', '13']);
});
it('L20 §5.9 / R4073: a lost answer after the first retry reports both facts', async () => {
  const jobs = [11, 12].map((id) => ({ id, status: 'failed' }));
  const { retry } = gitlab(jobs, [], (id) =>
    id === '12' ? new Response(null, { status: 502 }) : accepted(),
  );
  await expect(retry(['11', '12'])).rejects.toMatchObject({
    code: 'run.outcome_unknown',
    messageRef: { params: { context: 'partial', done: 1, total: 2 } },
  });
});
it('L20 §5.9 / R4073: a failure on the first retry keeps its own cause', async () => {
  const { retry } = gitlab(
    [{ id: 11, status: 'failed' }],
    [],
    () => new Response(null, { status: 403 }),
  );
  await expect(retry(['11'])).rejects.toMatchObject({ code: 'integrations.scope_missing' });
});
it('L20 §5.9 / R4074: a failed-only GitHub retry skips a job or check that a newer attempt replaced', async () => {
  const posts: string[] = [];
  const failed = { status: 'completed', conclusion: 'failure' };
  let attempt = 2;
  let checks = [12];
  const f = fixture((r, path) => {
    if (r.method === 'POST') {
      posts.push(path.replace('/repos/org/project', ''));
      return new Response(null, { status: 201 });
    }
    if (path.endsWith('/actions/runs')) return Response.json({ workflow_runs: [] });
    if (path.endsWith('/actions/runs/5')) return Response.json({ id: 5, run_attempt: attempt });
    if (path.endsWith('/actions/jobs/7'))
      return Response.json({ id: 7, run_id: 5, run_attempt: 1, ...failed });
    const check = { name: 'lint', head_sha: sha, app: { id: 3 }, ...failed };
    if (path.endsWith('/check-runs/9')) return Response.json({ id: 9, ...check });
    return Response.json({ check_runs: checks.map((id) => ({ ...check, id })) });
  });
  const input = { repoId: f.repoId, ids: ['7', 'check:9'], failedOnly: true };
  await f.service.rerunChecks(input, caller);
  expect(posts).toEqual([]);
  attempt = 1;
  checks = [9];
  await f.service.rerunChecks(input, caller);
  expect(posts).toEqual(['/actions/jobs/7/rerun', '/check-runs/9/rerequest']);
});
