import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup } from './fixture';

const fixture = setup(migratedTestDb, seedToolRun);
const answer = (_request: unknown, path: string) =>
  Response.json(path.endsWith('/actions/runs') ? { workflow_runs: [] } : []);
const settled = () => new Promise((resolve) => setImmediate(resolve));

function counted() {
  const paths: string[] = [];
  const f = fixture((request, path) => {
    paths.push(path);
    return answer(request, path);
  });
  return { f, paths, job: `forge:${f.repoId}` };
}

it('L22 §5.6: reads a repository again on request, only when it has a job', async () => {
  const { f, paths, job } = counted();
  expect(f.sync.runNow()).toEqual({ started: 0 });
  await f.events.poll(f.repoId);
  const first = paths.length;
  expect(first).toBeGreaterThan(0);
  expect(f.sync.runNow(['forge:other'])).toEqual({ started: 0 });
  expect(f.sync.runNow([job])).toEqual({ started: 1 });
  expect(f.sync.runNow()).toEqual({ started: 1 });
  while (paths.length < first * 2) await settled();
  await settled();
  // The second request met the first one still at work.
  expect(paths).toHaveLength(first * 2);
});

it('L22 §5.6: waits for the end of a rate limit', async () => {
  let requests = 0;
  const f = fixture(() => {
    requests += 1;
    return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
  });
  await expect(f.events.poll(f.repoId, 'issues')).rejects.toMatchObject({
    code: 'rpc.rate_limited',
  });
  const before = requests;
  expect(f.sync.runNow()).toEqual({ started: 0 });
  await settled();
  expect(requests).toBe(before);
});
