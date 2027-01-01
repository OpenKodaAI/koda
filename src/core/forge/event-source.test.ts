import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, pull, setup, sha } from './fixture';

const fixture = setup(migratedTestDb, seedToolRun);
const { signal } = new AbortController();
const MINUTE = 60_000;
const NOW = Date.parse('2026-01-02T00:00:00Z');
const later = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

const issue = (number: number, patch: object = {}) => ({
  number,
  title: `Issue ${number}`,
  state: 'open',
  user: { login: 'alice' },
  labels: [{ name: 'bug', color: 'ff0000' }],
  comments: 0,
  created_at: at,
  updated_at: at,
  ...patch,
});
const run = (id: number) => ({
  id,
  run_attempt: 1,
  name: 'CI',
  head_branch: 'main',
  head_sha: sha,
  path: '.github/workflows/ci.yml',
  event: 'push',
  status: 'completed',
  conclusion: 'failure',
  created_at: later(1),
  run_started_at: later(1),
  updated_at: later(2),
  head_commit: { message: 'x' },
});

function repository(provider: 'github' | 'gitlab' | 'bitbucket' = 'github') {
  const state = {
    issues: [issue(1)] as object[],
    pulls: [pull] as object[],
    releases: [] as object[],
    runs: [] as object[],
    hooks: new Map<string, Record<string, unknown>>(),
    status: 200,
    /** The provider does the work, and its answer is lost. */
    lose: false,
    unchanged: 0,
  };
  const f = fixture(async (req, path) => {
    if (state.status !== 200)
      return new Response(null, { status: state.status, headers: { 'retry-after': '120' } });
    const hook = /\/hooks(?:\/(\w+))?$/.exec(path);
    if (hook) {
      const body = req.method === 'GET' || req.method === 'DELETE' ? null : await req.json();
      const id = hook[1] ?? String(state.hooks.size + 1);
      if (req.method === 'GET')
        return Response.json(
          [...state.hooks].map(([key, value]) => ({ id: Number(key), ...value })),
        );
      if (hook[1] && !state.hooks.has(id)) return new Response(null, { status: 404 });
      if (req.method === 'DELETE') state.hooks.delete(id);
      else state.hooks.set(id, body as Record<string, unknown>);
      if (state.lose) {
        state.lose = false;
        throw new Error('connection reset');
      }
      return req.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : Response.json({ id: Number(id) });
    }
    const list = (values: object[]) => {
      const etag = `"${JSON.stringify(values).length}-${values.length}"`;
      if (req.headers.get('if-none-match') === etag) {
        state.unchanged += 1;
        return new Response(null, { status: 304 });
      }
      return Response.json(values, { headers: { etag } });
    };
    if (path.endsWith('/issues')) return list(state.issues);
    if (path.endsWith('/pulls')) return list(state.pulls);
    if (path.endsWith('/releases')) return list(state.releases);
    if (path.endsWith('/actions/runs')) return Response.json({ workflow_runs: state.runs });
    const single = /\/(issues|pulls)\/(\d+)$/.exec(path);
    const found = (single?.[1] === 'pulls' ? state.pulls : state.issues).find(
      (value) => (value as { number: number }).number === Number(single?.[2]),
    );
    if (found) return Response.json(found);
    if (single) return new Response(null, { status: 404 });
    return Response.json([]);
  }, provider);
  f.clock.set(NOW);
  const watched = {
    source: provider,
    accountId: f.target.accountId,
    resource: `repo:${f.repoId}`,
  };
  const poll = (cursor: string | null, ...events: string[]) =>
    f.events.source.poll(watched, cursor, signal, { events: new Set(events), queries: [] });
  return { f, state, watched, poll, source: f.events.source };
}
const names = (events: readonly { kind: string; event?: string }[]) =>
  events.flatMap(({ event }) => event ?? []);

it('L18 AC 15: a new issue is told once, an unchanged list costs nothing, and old issues are no news', async () => {
  const { state, poll } = repository();
  const first = await poll(null, 'issues.opened');
  expect(names(first.events)).toEqual([]);
  expect(first.events).toMatchObject([{ kind: 'item', state: { status: 'open' } }]);
  const second = await poll(first.cursor, 'issues.opened');
  expect(second.events).toEqual([]);
  expect(state.unchanged).toBeGreaterThan(0);
  state.issues = [issue(2, { created_at: later(1), updated_at: later(1) }), issue(1)];
  const third = await poll(second.cursor, 'issues.opened');
  expect(third.events.filter(({ kind }) => kind === 'occurrence')).toMatchObject([
    {
      event: 'issues.opened',
      title: 'Issue 2',
      actor: { id: 'alice' },
      fields: { label: ['bug'], author: 'alice', status: 'open' },
      thread: '2',
    },
  ]);
  expect((await poll(third.cursor, 'issues.opened')).events).toEqual([]);
});

it('L18 §5.7.1: an issue that closes changes its status, with the same key on both paths', async () => {
  const { state, poll, source, watched } = repository();
  const first = await poll(null, 'issues.closed');
  state.issues = [issue(1, { state: 'closed', updated_at: later(2) })];
  const told = await source.ingest(
    watched,
    {
      id: 'd1',
      headers: { 'x-github-event': 'issues' },
      body: { action: 'closed', issue: { number: 1 } },
      cursor: first.cursor,
    },
    signal,
  );
  const polled = await poll(first.cursor, 'issues.closed');
  const change = {
    kind: 'item',
    state: { status: 'closed' },
    changeIds: { status: `closed:${Date.parse(later(2))}` },
  };
  expect(told).toMatchObject([{ ...change, previous: { status: 'open' } }]);
  expect(polled.events).toMatchObject([change]);
});

it.each([
  ['issues', { action: 'deleted', issue: { number: 9 } }],
  ['pull_request', { action: 'opened', pull_request: { number: 9 } }],
])('L18 §5.7.1: a delivery about something that is gone (%s) tells nothing', async (kind, body) => {
  const { source, watched } = repository();
  const delivery = { id: 'd1', headers: { 'x-github-event': kind }, body, cursor: null };
  await expect(source.ingest(watched, delivery, signal)).resolves.toEqual([]);
});

it('L18 §5.7.1: a failed workflow and a merged pull request are told, an old merge is not', async () => {
  const { state, poll } = repository();
  const wanted = ['workflow_run.failed', 'pull_request.merged', 'pull_request.opened'];
  const first = await poll(null, ...wanted);
  expect(first.events.filter(({ kind }) => kind === 'occurrence')).toEqual([]);
  state.runs = [run(7)];
  state.pulls = [
    { ...pull, state: 'closed', merged_at: later(3), merged: true, updated_at: later(3) },
    // Closed before anybody watched, and only listed now.
    { ...pull, number: 2, state: 'closed', merged_at: at, merged: true },
  ];
  const next = await poll(first.cursor, ...wanted);
  expect(names(next.events).sort()).toEqual(['pull_request.merged', 'workflow_run.failed']);
});

it('L18 §5.7.1: releases are read only while somebody asks, and only new ones are told', async () => {
  const { f, state, poll } = repository();
  const made = (id: number, minutes: number) => ({
    id,
    tag_name: `v${id}`,
    name: `Version ${id}`,
    published_at: later(minutes),
    author: { login: 'alice' },
    draft: false,
    prerelease: false,
  });
  await poll(null, 'issues.opened');
  expect(f.send.mock.calls.some(([req]) => req.url.includes('/releases'))).toBe(false);
  state.releases = [made(1, 1)];
  const first = await poll(null, 'release.published');
  state.releases = [{ ...made(3, 9), draft: true }, made(2, 5), made(1, 1)];
  const next = await poll(first.cursor, 'release.published');
  expect(next.events).toMatchObject([{ event: 'release.published', fields: { tag: 'v2' } }]);
  expect((await poll(next.cursor, 'release.published')).events).toEqual([]);
});

it('L18 §5.7.2: a refusal for its rate says how long to wait', async () => {
  const { state, poll } = repository();
  const first = await poll(null, 'issues.opened');
  state.status = 429;
  const refused = await poll(first.cursor, 'issues.opened').catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: 'rpc.rate_limited' });
  const { messageRef } = refused as { messageRef: { params: { retryAfterMs: number } } };
  expect(messageRef.params.retryAfterMs).toBeGreaterThanOrEqual(120_000);
});

it('L20 §3.2: a webhook is made, moved and removed, and its secret is only in the request', async () => {
  const { f, state, watched, source } = repository();
  const hook = { url: 'https://t.example/events/a', secretRef: 'secret://sec_1', events: [] };
  const made = await source.registerHook?.(watched, hook, signal);
  expect(state.hooks.get('1')).toMatchObject({ config: { url: hook.url, secret: 'fixture' } });
  const moved = { ...hook, vendorHookId: '1', url: 'https://t.example/events/b' };
  state.lose = true;
  await expect(source.updateHook?.(watched, moved, signal)).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  await source.updateHook?.(watched, moved, signal);
  expect(state.hooks.get('1')).toMatchObject({ config: { url: moved.url } });
  state.lose = true;
  await source.removeHook?.(watched, made?.vendorHookId ?? '', signal).catch(() => undefined);
  // The first request did it. The second finds nothing, which is what was asked.
  await source.removeHook?.(watched, made?.vendorHookId ?? '', signal);
  expect(state.hooks.size).toBe(0);
  const stored = JSON.stringify(f.db.conn.prepare('select * from forge_objects').all());
  expect(stored).not.toContain('"secret":"fixture"');
});

it('L20 §3.2: a webhook whose answer was lost is found again and not made twice', async () => {
  const { state, watched, source } = repository();
  state.lose = true;
  const hook = { url: 'https://t.example/events/a', secretRef: 'secret://sec_1', events: [] };
  expect(await source.registerHook?.(watched, hook, signal)).toEqual({ vendorHookId: '1' });
  expect(state.hooks.size).toBe(1);
});

it('L18 §5.7.1: the account of a trigger must be the account of the repository', async () => {
  const { source, watched } = repository();
  await expect(
    source.poll({ ...watched, accountId: 'acc_other' }, null, signal, {
      events: new Set(['issues.opened']),
      queries: [],
    }),
  ).rejects.toMatchObject({ code: 'integrations.account_mismatch' });
});
