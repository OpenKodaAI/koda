import { expect, it } from 'vitest';
import { at, eventFixture, NOW, told, TOKEN } from './fixture';

const issue = (id: string, patch: object = {}) => ({
  id,
  identifier: `ENG-${id}`,
  url: `https://linear.app/x/issue/ENG-${id}`,
  title: `Issue ${id}`,
  priority: 2,
  createdAt: at(-600),
  updatedAt: at(-600),
  state: { name: 'Todo' },
  assignee: null,
  creator: { id: 'u1', name: 'Alice' },
  team: { id: 'T1', key: 'ENG' },
  labels: { nodes: [{ name: 'bug' }] },
  history: { nodes: [] as object[] },
  ...patch,
});
const moved = (id: string, minutes: number, from: string, to: string) => ({
  id,
  createdAt: at(minutes),
  actor: { id: 'u2', name: 'Bob' },
  fromState: { name: from },
  toState: { name: to },
  fromAssignee: null,
  toAssignee: null,
});
const comment = (id: string, minutes: number) => ({
  id,
  body: 'Hello',
  createdAt: at(minutes),
  updatedAt: at(minutes),
  user: { id: 'u2', name: 'Bob' },
  issue: { id: '1', title: 'Issue 1', team: { id: 'T1' } },
});

function linear() {
  const vendor = {
    issues: [issue('1')] as ReturnType<typeof issue>[],
    comments: [] as ReturnType<typeof comment>[],
    queries: [] as { query: string; variables: Record<string, unknown> }[],
    page: 50,
    reply: null as Response | null,
  };
  const list = <T extends { updatedAt: string }>(values: T[], filter: unknown, after: unknown) => {
    const since = (filter as { updatedAt?: { gte: string } }).updatedAt?.gte ?? '';
    const all = values
      .filter(({ updatedAt }) => updatedAt >= since)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const start = Number(after ?? 0);
    const end = start + vendor.page;
    return {
      nodes: all.slice(start, end),
      pageInfo: { hasNextPage: end < all.length, endCursor: String(end) },
    };
  };
  const f = eventFixture('linear', async (request) => {
    if (vendor.reply) return vendor.reply;
    const body = (await request.clone().json()) as (typeof vendor.queries)[number];
    vendor.queries.push(body);
    const { query, variables } = body;
    if (query.includes('viewer')) return { data: { viewer: { id: 'me' } } };
    if (query.includes('KodaChanges'))
      return {
        data: {
          issues: list(vendor.issues, variables['issues'], 0),
          comments: list(vendor.comments, variables['comments'], 0),
        },
      };
    if (query.includes('KodaIssues'))
      return { data: { page: list(vendor.issues, variables['filter'], variables['after']) } };
    if (query.includes('KodaComments'))
      return { data: { page: list(vendor.comments, variables['filter'], variables['after']) } };
    return { data: { issue: vendor.issues.find(({ id }) => id === variables['id']) ?? null } };
  });
  return { ...f, vendor };
}

it('L18 §5.7.2: the first look keeps the issues, tells nothing and remembers who the account is', async () => {
  const x = linear();
  // Written long before the trigger, and after the newest change of an issue.
  x.vendor.comments = [comment('c0', -30)];
  const first = await x.poll(null, { on: 'linear-team:T1' });
  expect(told(first.events)).toEqual([]);
  expect(first.events).toMatchObject([{ kind: 'item', state: { status: 'Todo' } }]);
  expect(x.actors.get('acc_1')).toBe('me');
  expect((await x.poll(first.cursor, { on: 'linear-team:T1' })).events).toEqual([]);
  expect(x.vendor.queries.at(-1)?.variables).toEqual({
    issues: { team: { id: { eq: 'T1' } }, updatedAt: { gte: at(0) } },
    comments: { issue: { team: { id: { eq: 'T1' } } }, updatedAt: { gte: at(0) } },
  });
});

it('L18 AC 50: what changed in a team is one request, with issues, moves and comments in their order', async () => {
  const x = linear();
  const first = await x.poll(null);
  const before = x.requests.length;
  x.vendor.issues = [
    issue('1', {
      updatedAt: at(3),
      state: { name: 'Done' },
      history: { nodes: [moved('h1', 3, 'Todo', 'Done')] },
    }),
    issue('2', { createdAt: at(1), updatedAt: at(1) }),
  ];
  x.vendor.comments = [comment('c1', 2)];
  const next = await x.poll(first.cursor);
  expect(x.requests.length - before).toBe(1);
  expect(next.events).toMatchObject([
    { event: 'issue.created', key: 'issue:2:created', resource: 'linear-team:T1' },
    { kind: 'item', item: { id: '2' } },
    { event: 'comment.created', key: 'msg:1:c1', thread: '1', actor: { id: 'u2' } },
    {
      kind: 'item',
      item: { id: '1', key: 'ENG-1' },
      state: { status: 'Done' },
      previous: { status: 'Todo' },
      changeIds: { status: 'h1' },
      actor: { id: 'u2' },
      occurredAt: NOW + 180_000,
    },
  ]);
  // The newest is read again, because more can have the same time. It is no news.
  expect(told((await x.poll(next.cursor)).events)).toEqual([]);
});

it('L18 §5.7.2: every page is read before the position moves', async () => {
  const x = linear();
  const first = await x.poll(null);
  x.vendor.page = 2;
  x.vendor.issues = [1, 2, 3, 4, 5].map((n) =>
    issue(`n${n}`, { createdAt: at(n), updatedAt: at(n) }),
  );
  const next = await x.poll(first.cursor);
  expect(next.gap).toBeUndefined();
  expect(next.events.flatMap((e) => (e.kind === 'occurrence' ? [e.item.id] : []))).toEqual([
    'n1',
    'n2',
    'n3',
    'n4',
    'n5',
  ]);
});

it('L18 AC 64: a delivery reads the history once, and only the fields it names have changed', async () => {
  const x = linear();
  x.vendor.issues = [
    issue('1', {
      updatedAt: at(5),
      state: { name: 'Done' },
      history: { nodes: [moved('h1', 5, 'Todo', 'Done')] },
    }),
  ];
  const deliver = (updatedFrom: object) =>
    x.ingest({ action: 'update', type: 'Issue', data: { id: '1' }, updatedFrom });
  expect(await deliver({ updatedAt: at(0), title: 'Old' })).toMatchObject([
    { event: 'issue.changed' },
    { kind: 'item', previous: {}, state: { status: 'Done' } },
  ]);
  expect(x.requests).toHaveLength(1);
  expect(await deliver({ updatedAt: at(0), stateId: 's1' })).toMatchObject([
    { event: 'issue.changed' },
    { previous: { status: 'Todo' }, changeIds: { status: 'h1' } },
  ]);
});

it('L16 AC 40: a comment is told with the vendor id that the tool call returned', async () => {
  const x = linear();
  const { updatedAt: _updated, ...data } = comment('c9', 1);
  expect(await x.ingest({ action: 'create', type: 'Comment', data })).toMatchObject([
    { event: 'comment.created', key: 'msg:1:c9', item: { kind: 'comment', id: 'c9' }, thread: '1' },
    { event: 'issue.changed', key: 'issue:1:comment:c9' },
  ]);
  expect(await x.ingest({ action: 'remove', type: 'Comment', data })).toEqual([]);
  expect(await x.ingest({ action: 'create', type: 'Reaction', data })).toEqual([]);
});

it('L18 §5.7.2: a refusal is told apart: rate, credential and an answer that repeats the token', async () => {
  const x = linear();
  const refuse = async (reply: Response) => {
    x.vendor.reply = reply;
    return x.poll(null).catch((error: unknown) => error);
  };
  const limited = Response.json(
    { errors: [{ message: 'slow down', extensions: { code: 'RATELIMITED' } }] },
    { status: 400, headers: { 'x-ratelimit-requests-reset': String(NOW + 90_000) } },
  );
  expect(await refuse(limited)).toMatchObject({
    code: 'rpc.rate_limited',
    messageRef: { params: { retryAfterMs: 90_000 } },
  });
  expect(await refuse(new Response(null, { status: 401 }))).toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  // The credential of the events is not the one of the account.
  expect(x.rejected).toEqual([]);
  expect(await refuse(Response.json({ data: { viewer: { id: TOKEN } } }))).toMatchObject({
    code: 'net.unreachable',
  });
  expect(await refuse(Response.json({ data: {} }))).toMatchObject({ code: 'net.unreachable' });
});

it('R4111: without a published signature there is no webhook, and without a credential no event', () => {
  const { definition, state } = linear();
  expect(definition.paths).toEqual({ poll: true, webhook: false });
  expect(definition.webhook?.recorded).toBe(false);
  expect(definition.needs?.('acc_1')).toBeUndefined();
  state.api = false;
  expect(definition.needs?.('acc_1')).toBe('api-credential');
});

it('L18 §5.7.3: the task sync hears of every change, also of an archived issue and a comment', async () => {
  const x = linear();
  const { cursor } = await x.poll(null);
  x.vendor.issues = [
    issue('1', { updatedAt: at(1) }),
    issue('2', { updatedAt: at(2), createdAt: at(1), archivedAt: at(2) }),
  ];
  x.vendor.comments = [comment('c1', 3)];
  const { events } = await x.poll(cursor, { events: ['issue.changed'] });
  const changed = events.filter(
    (event) => event.kind === 'occurrence' && event.event === 'issue.changed',
  );
  expect(changed).toMatchObject([
    { key: `issue:1:changed:${NOW + 60_000}`, fields: { issue: '1', created: at(-600) } },
    { key: `issue:2:changed:${NOW + 120_000}` },
    { key: 'issue:1:comment:c1', fields: { issue: '1', created: null } },
  ]);
  // A trigger does not hear of an issue that was thrown away.
  expect(told(events)).not.toContain('issue.created');
  expect(x.definition.events.map(({ name }) => name)).not.toContain('issue.changed');
  expect(await x.ingest({ action: 'remove', type: 'Issue', data: { id: '1' } })).toMatchObject([
    { event: 'issue.changed', fields: { issue: '1' } },
  ]);
});
