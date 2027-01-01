import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { createConnectionTransport } from '../provider-net';
import { FakeClock } from '../kernel';
import { caller, pull, setup } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);

it('L20 AC 11: loopback peer sees conditional GET on a bound path through the guarded transport', async () => {
  const paths: string[] = [];
  let validated = false;
  const server = createServer((request, response) => {
    paths.push(request.url ?? '');
    if (request.headers['if-none-match'] === '"page-1"') {
      validated = true;
      response.writeHead(304).end();
    } else response.writeHead(200, { etag: '"page-1"' }).end(JSON.stringify([pull]));
  });
  const transport = createConnectionTransport({
    clock: new FakeClock(),
    resolver: async () => ['127.0.0.1'],
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new TypeError();
    const origin = 'http://127.0.0.1:' + address.port;
    const f = fixture((r) => {
      const url = new URL(r.url);
      expect(url.origin).toBe('https://api.github.com');
      return transport.send(
        new Request(origin + url.pathname + url.search, {
          headers: r.headers,
          signal: r.signal,
          redirect: 'manual',
        }),
        { kind: 'mcp', origin },
      );
    });
    const a = await f.service.listPulls(f.list, caller);
    expect(await f.service.listPulls(f.list, caller)).toEqual(a);
    expect(validated).toBe(true);
    expect(paths).toEqual(
      Array(2).fill('/repos/org/project/pulls?state=open&sort=updated&direction=desc&per_page=100'),
    );
  } finally {
    transport.close();
    server.closeAllConnections();
    server.close();
  }
});
it('L20 AC 11: limits each account to four and stops signed requests on account changes', async () => {
  let inFlight = 0,
    max = 0;
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const f = fixture(async () => {
    inFlight++;
    max = Math.max(max, inFlight);
    await gate;
    inFlight--;
    return Response.json([pull]);
  });
  const pending = Promise.allSettled(
    Array.from({ length: 7 }, () => f.service.listPulls(f.list, caller)),
  );
  await expect.poll(() => max).toBe(4);
  f.target.accountId = f.ids.next('acc');
  release();
  expect((await pending).every((x) => x.status === 'rejected')).toBe(true);
  expect(f.send).toHaveBeenCalledTimes(4);
});
it('L20 AC 14: never replay an uncertain dispatch or send headers to an unrelated log redirect', async () => {
  const f = fixture((r, path) => {
    if (r.method === 'POST') throw new TypeError('lost response');
    if (path.endsWith('/runs')) return Response.json({ workflow_runs: [] });
    if (path.endsWith('/logs'))
      return new Response(null, {
        status: 302,
        headers: { location: 'https://unrelated.example/path' },
      });
    return Response.json({ id: 1, status: 'completed', conclusion: 'failure' });
  });
  const i = { repoId: f.repoId, ref: 'main', workflow: 'deploy.yml', inputs: { env: 'fixture' } };
  for (const code of ['forge.unavailable', 'run.outcome_unknown'])
    await expect(f.service.dispatchWorkflow(i, caller)).rejects.toMatchObject({ code });
  expect(f.send.mock.calls.filter(([r]) => r.method === 'POST')).toHaveLength(1);
  const log = await f.service.jobLog({ repoId: f.repoId, jobId: '1' }, caller);
  await expect(log.next()).rejects.toMatchObject({ code: 'forge.log_unavailable' });
  expect(f.send.mock.calls.every(([r]) => new URL(r.url).host === 'api.github.com')).toBe(true);
});
it('L20 AC 14: REST dispatch, failed-only run, one job, cancellation and GitLab variables use distinct paths', async () => {
  const writes: unknown[] = [];
  for (const provider of ['github', 'gitlab'] as const) {
    const f = fixture(async (r, path) => {
      if (r.method === 'POST') {
        writes.push([path, r.body ? await r.json() : null]);
        return new Response(null, { status: 204 });
      }
      return Response.json(
        path.endsWith('/runs')
          ? { workflow_runs: [] }
          : path.endsWith('/pipelines')
            ? []
            : { repository_object_format: 'sha1' },
      );
    }, provider);
    const repoId = f.repoId;
    const workflow = provider === 'github' ? 'deploy.yml' : 'default';
    await f.service.dispatchWorkflow(
      { repoId, workflow, inputs: { stage: 'test' }, ref: 'main' },
      caller,
    );
    if (provider === 'github') {
      await f.service.rerunChecks({ repoId, ids: ['run:1'], failedOnly: true }, caller);
      await f.service.rerunChecks({ repoId, ids: ['2'] }, caller);
      await f.service.cancelPipeline({ repoId, pipelineId: '1' }, caller);
    }
  }
  expect(writes).toEqual([
    [
      '/repos/org/project/actions/workflows/deploy.yml/dispatches',
      { ref: 'main', inputs: { stage: 'test' } },
    ],
    ['/repos/org/project/actions/runs/1/rerun-failed-jobs', null],
    ['/repos/org/project/actions/jobs/2/rerun', null],
    ['/repos/org/project/actions/runs/1/cancel', null],
    [
      '/api/v4/projects/org%2Fproject/pipeline',
      { ref: 'main', variables: [{ key: 'stage', value: 'test' }] },
    ],
  ]);
});
it('L20 AC 11, 36: visible reads use the account-bound projection while the poll owns refresh', async () => {
  const f = fixture(() => Response.json([pull]));
  await f.service.listPulls(f.list, caller);
  const release = f.visible(f.repoId);
  expect((await f.service.listPulls(f.list, caller)).items[0]?.title).toBe('topic');
  expect(f.send).toHaveBeenCalledTimes(1);
  f.target.accountId = f.ids.next('acc');
  expect([...f.search.entityIds()]).toEqual([]);
  await f.service.listPulls(f.list, caller);
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.send.mock.calls[1]?.[0].headers.has('if-none-match')).toBe(false);
  release();
});

it('R2688 restricts cleanup to the current authorized worktree and account', async () => {
  const f = fixture(() => new Response(null, { status: 401 }));
  const key = () => f.projects.cacheScope(f.repoId, 'tree');
  const before = key();
  expect(before).toMatch(/^[a-f0-9]{64}$/);
  expect(f.resolve).toHaveBeenCalledWith(f.repoId, 'tree');
  f.resolve.mockReturnValueOnce(null);
  expect(key()).toBeUndefined();
  f.resolve.mockReturnValueOnce({ ...f.target, expired: true });
  expect(key()).toBeUndefined();
  f.target.accountId = f.ids.next('acc');
  expect(key()).not.toBe(before);
  await expect(f.service.listPulls(f.list, caller)).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  expect(key()).toBeUndefined();
});
