import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, noThreads, pull, setup } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);

const failed = { status: 'completed', conclusion: 'failure', completed_at: at };
const head = pull.head.sha;
const actions = {
  id: 70,
  name: 'test',
  head_sha: head,
  app: { slug: 'github-actions' },
  details_url: 'https://github.com/org/project/actions/runs/5/job/7',
  ...failed,
};
const hosted = {
  id: 71,
  name: 'Preview',
  head_sha: head,
  app: { slug: 'preview' },
  details_url: 'https://preview.example/org/project/deploy',
  ...failed,
};
/** A pull request with an Actions job, a check of another app and a commit status, all failed. */
function github(runs: object[]) {
  const f = fixture((_, path) => {
    if (path.endsWith('/pulls/3')) return Response.json(pull);
    if (path === '/graphql')
      return Response.json({
        data: { repository: { pullRequest: { reviewDecision: null, reviewThreads: noThreads } } },
      });
    if (path.endsWith('/check-runs')) return Response.json({ check_runs: runs });
    if (path.endsWith('/check-runs/71')) return Response.json(hosted);
    if (path.endsWith('/statuses'))
      return Response.json([{ id: 9, context: 'ci/other', state: 'failure', updated_at: at }]);
    if (path.endsWith('/actions/jobs/7'))
      return Response.json({ id: 7, run_id: 5, head_sha: head, ...failed });
    if (path.endsWith('/actions/jobs/7/logs')) return new Response('assertion failed');
    return Response.json([]);
  });
  const fix = (checkIds: string[]) => f.service.fixChecks({ ...f.subject, checkIds }, caller);
  return { f, fix };
}

it('L20 §5.9 / R4077: a check id says whether Koda can read its log', async () => {
  const { f, fix } = github([actions, hosted]);
  const { checks } = await f.service.getPull(f.subject, caller);
  expect(checks.map((v) => v.id)).toEqual(['7', 'check:71', 'status:9']);
  await expect(fix(['7'])).resolves.toMatchObject({ value: { runId: expect.any(String) } });
  for (const id of ['check:71', 'status:9'])
    await expect(fix([id])).rejects.toMatchObject({ code: 'forge.log_unavailable' });
});
it('L20 §5.9 / R4077: a check without a log does not stop the work on the ones that have one', async () => {
  const { f, fix } = github([hosted, actions]);
  await fix(['check:71', '7', 'status:9']);
  const [input] = f.run.mock.calls.at(-1) ?? [];
  expect(JSON.parse(input?.untrusted ?? '[]')).toEqual([
    { name: 'Preview', log: null },
    expect.objectContaining({ name: 'test', log: 'assertion failed' }),
    { name: 'ci/other', log: null },
  ]);
});
it('L20 §5.9 / R4077: only GitHub Actions may point a check at a job of the repository', async () => {
  const { f } = github([{ ...actions, app: { slug: 'preview' } }]);
  const { checks } = await f.service.getPull(f.subject, caller);
  expect(checks[0]?.id).toBe('check:70');
});
