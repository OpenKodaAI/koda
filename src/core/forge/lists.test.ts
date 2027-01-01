import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { toIso } from '../kernel';
import { at, caller, pull, setup, sha } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);

/** One vendor page of `items`, with a `Link` to the next one. */
function page(r: Request, items: object[], field?: string) {
  const url = new URL(r.url);
  const n = Number(url.searchParams.get('page') ?? 1);
  const size = Number(url.searchParams.get('per_page') ?? 30);
  const values = items.slice((n - 1) * size, n * size);
  url.searchParams.set('page', String(n + 1));
  return Response.json(field ? { [field]: values } : values, {
    headers: n * size < items.length ? { link: '<' + url.href + '>; rel="next"' } : {},
  });
}
const run = (id: number) => ({
  id,
  name: 'CI',
  head_sha: sha,
  head_branch: 'main',
  head_commit: { message: 'title' },
  event: 'push',
  run_attempt: 1,
  status: 'completed',
  conclusion: 'success',
  created_at: toIso(Date.parse(at) + id * 1000),
});
const newestFirst = <T>(total: number, make: (n: number) => T) =>
  Array.from({ length: total }, (_, i) => make(total - i));
/** 3 004 pulls, of which only the oldest three are open. */
const history = newestFirst(3004, (number) => ({
  ...pull,
  number,
  state: number > 3 ? 'closed' : 'open',
  updated_at: toIso(Date.parse(at) + number * 1000),
}));
function repository() {
  return fixture((r, path) => {
    const wanted = new URL(r.url).searchParams.get('state') ?? 'all';
    if (path.endsWith('/runs')) return page(r, [], 'workflow_runs');
    if (path.endsWith('/issues')) return page(r, []);
    return page(
      r,
      history.filter((v) => wanted === 'all' || v.state === wanted),
    );
  });
}

it('L20 §5.9 / R4071: a repository with 3 001 workflow runs lists the newest and says there are more', async () => {
  const runs = newestFirst(3001, run);
  const f = fixture((r) => page(r, runs, 'workflow_runs'));
  const first = await f.service.listPipelines({ repoId: f.repoId }, caller);
  expect(first.items.map((p) => p.id)).toEqual(runs.slice(0, 100).map((v) => String(v.id)));
  expect(f.send.mock.calls.length).toBeLessThanOrEqual(2);
  const cursor = first.nextCursor ?? '';
  // A new run moves the window. A cursor for the old one must not skip or repeat an entry.
  const second = await f.service.listPipelines({ repoId: f.repoId, cursor }, caller);
  expect(second.items[0]?.id).toBe('2901');
  runs.unshift(run(3002));
  await expect(f.service.listPipelines({ repoId: f.repoId, cursor }, caller)).rejects.toMatchObject(
    { code: 'forge.unavailable' },
  );
});
it('L20 §5.8 / R4071: open pulls are listed at once in a repository with a long closed history', async () => {
  const f = repository();
  const open = await f.service.listPulls(f.list, caller);
  expect(open.items.map((p) => p.number)).toEqual([3, 2, 1]);
  expect(open.nextCursor).toBeNull();
  expect(f.send).toHaveBeenCalledTimes(1);
  const closed = await f.service.listPulls({ ...f.list, state: 'closed' }, caller);
  expect(closed.items[0]?.number).toBe(3004);
  expect(closed.nextCursor).not.toBeNull();
  expect(f.send).toHaveBeenCalledTimes(2);
});
it('L20 §5.12 / R4071: a poll reads a bounded window and only a complete cache answers a list', async () => {
  const f = repository();
  const stop = f.visible(f.repoId);
  await f.events.poll(f.repoId, 'pulls');
  // One page of recent changes and one page of open pulls.
  expect(f.send).toHaveBeenCalledTimes(2);
  expect((await f.service.listPulls(f.list, caller)).items.map((p) => p.number)).toEqual([3, 2, 1]);
  expect(f.send).toHaveBeenCalledTimes(2);
  const closed = await f.service.listPulls({ ...f.list, state: 'closed' }, caller);
  expect(closed.nextCursor).not.toBeNull();
  expect(f.send).toHaveBeenCalledTimes(3);
  stop();
});
it('L20 §5.12 / R4071: an open pull missing from a complete open list is not listed from the cache', async () => {
  const f = repository();
  await f.service.listPulls(f.list, caller);
  const old = history.find((v) => v.number === 2);
  if (!old) throw new TypeError();
  const stop = f.visible(f.repoId);
  // Closed long ago while Koda was not running, so it is not among the recent changes.
  old.state = 'closed';
  try {
    await f.events.poll(f.repoId, 'pulls');
    const { items } = await f.service.listPulls(f.list, caller);
    expect(items.map((p) => p.number)).toEqual([3, 1]);
  } finally {
    old.state = 'open';
    stop();
  }
});
it('L20 §5.8 / R4071: issues skip pull requests and keep the honest end of the window', async () => {
  const items = newestFirst(250, (number) => ({
    ...pull,
    number,
    ...(number % 2 ? { pull_request: {} } : {}),
  }));
  const f = fixture((r) => page(r, items));
  const list = { repoId: f.repoId, state: 'open' as const };
  const first = await f.service.listIssues(list, caller);
  expect(first.items).toHaveLength(100);
  const cursor = first.nextCursor ?? '';
  const rest = await f.service.listIssues({ ...list, cursor }, caller);
  expect(rest.items).toHaveLength(25);
  expect(rest.nextCursor).toBeNull();
});
it('L20 §5.9 / R4071: a GitLab pipeline list reads each commit once and at most twenty at a time', async () => {
  const hash = (n: number) => n.toString(16).padStart(40, '0');
  const list = newestFirst(60, (id) => ({
    id,
    sha: hash(Math.ceil(id / 2)),
    ref: 'main',
    source: 'push',
    status: 'success',
    created_at: at,
    updated_at: at,
  }));
  const commits: string[] = [];
  const f = fixture((r, path) => {
    if (path.includes('/commits/')) {
      commits.push(path);
      return Response.json({ message: 'title' });
    }
    return path.endsWith('/pipelines')
      ? page(r, list)
      : Response.json({ path_with_namespace: 'org/project' });
  }, 'gitlab');
  const read = () => f.service.listPipelines({ repoId: f.repoId }, caller);
  const first = await read();
  expect(first.items).toHaveLength(60);
  expect(commits).toHaveLength(20);
  expect(first.items.filter((p) => p.commitMessage === 'title')).toHaveLength(40);
  const second = await read();
  expect(new Set(commits).size).toBe(30);
  expect(commits).toHaveLength(30);
  expect(second.items.every((p) => p.commitMessage === 'title')).toBe(true);
});
