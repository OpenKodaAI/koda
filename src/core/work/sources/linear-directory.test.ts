import { expect, it } from 'vitest';
import { linearDirectory } from './linear-directory';
import { LINEAR_QUERIES } from './linear-queries';
import type { UpstreamValue } from './ports';

const signal = new AbortController().signal;
type Answer = unknown;
/** Answers by the name of the query. */
function api(answers: Record<string, Answer | ((variables: Record<string, unknown>) => Answer)>) {
  const calls: { name: string; variables: Record<string, unknown> }[] = [];
  const linear = (
    _account: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<unknown> => {
    const name = Object.entries(LINEAR_QUERIES).find(([, text]) => text === query)?.[0] ?? '';
    calls.push({ name, variables });
    const answer = answers[name];
    return Promise.resolve(
      typeof answer === 'function' ? (answer as (v: unknown) => unknown)(variables) : answer,
    );
  };
  return { calls, directory: linearDirectory({ linear }) };
}
const none = { nodes: [] };
const issue = (more: Record<string, unknown> = {}) => ({
  id: 'uuid-1',
  identifier: 'ENG-12',
  url: 'https://linear.app/acme/issue/ENG-12',
  title: 'Login fails',
  description: null,
  priority: 1,
  dueDate: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  archivedAt: null,
  trashed: null,
  state: { id: 's1', name: 'Todo', type: 'unstarted' },
  assignee: { id: 'u1', name: 'Ann' },
  team: { id: 'team-1', organization: { id: 'org-1' } },
  labels: { nodes: [{ name: 'Bug' }] },
  history: none,
  comments: none,
  ...more,
});

it('L17 AC 35: a whole issue is read at once, by its id, key or address', async () => {
  const { directory, calls } = api({
    issue: {
      issue: issue({
        history: {
          nodes: [
            { createdAt: '2026-12-02T10:00:00Z', fromPriority: 3, toPriority: 1 },
            { createdAt: '2026-12-01T12:00:00Z', fromPriority: 0, toPriority: 3 },
            { createdAt: '2026-12-01T11:00:00Z', toState: { id: 's1' }, addedLabelIds: ['l1'] },
          ],
        },
        comments: {
          nodes: [
            { id: 'c2', body: 'Later', createdAt: '2026-12-02T09:00:00Z', user: null },
            {
              id: 'c1',
              body: 'First',
              createdAt: '2026-12-02T08:00:00Z',
              user: { id: 'u1', name: 'Ann' },
            },
          ],
        },
      }),
    },
  });
  expect(await directory.read('acc', 'uuid-1', signal)).toEqual({
    id: 'uuid-1',
    ref: 'linear:org-1:uuid-1',
    key: 'ENG-12',
    url: 'https://linear.app/acme/issue/ENG-12',
    scopeId: 'team-1',
    title: 'Login fails',
    description: '',
    state: { id: 's1', name: 'Todo', type: 'unstarted' },
    priority: 'urgent',
    labels: ['Bug'],
    due: null,
    assignee: { id: 'u1', name: 'Ann' },
    createdAt: Date.parse('2026-12-01T10:00:00Z'),
    updatedAt: Date.parse('2026-12-02T10:00:00Z'),
    times: {
      priority: Date.parse('2026-12-02T10:00:00Z'),
      state: Date.parse('2026-12-01T11:00:00Z'),
      labels: Date.parse('2026-12-01T11:00:00Z'),
    },
    gone: false,
    comments: [
      {
        id: 'c1',
        author: 'Ann',
        text: 'First',
        at: Date.parse('2026-12-02T08:00:00Z'),
        marker: 'c1',
      },
      {
        id: 'c2',
        author: 'Linear',
        text: 'Later',
        at: Date.parse('2026-12-02T09:00:00Z'),
        marker: 'c2',
      },
    ],
  });
  for (const text of ['eng-12', 'https://linear.app/acme/issue/ENG-12/login-fails'])
    expect(await directory.find('acc', { text, limit: 5 }, signal)).toMatchObject([
      { id: 'uuid-1', state: 'Todo' },
    ]);
  expect(calls.slice(1).map(({ variables }) => variables)).toEqual([
    { id: 'ENG-12' },
    { id: 'ENG-12' },
  ]);
  const other = { text: 'ENG-12', scopeId: 'team-2', limit: 5 };
  expect(await directory.find('acc', other, signal)).toEqual([]);
});

it.each([
  ['a missing one', { issue: null }, null],
  ['one that nobody has', null, null],
])('L17 AC 46: %s is null and no error', async (_name, answer, expected) => {
  expect(await api({ issue: answer }).directory.read('acc', 'x', signal)).toBe(expected);
});
it('L17 AC 46: an archived or trashed issue is gone', async () => {
  for (const more of [{ archivedAt: '2026-12-03T00:00:00Z' }, { trashed: true }])
    expect(
      await api({ issue: { issue: issue(more) } }).directory.read('acc', 'x', signal),
    ).toMatchObject({ gone: true });
});

it('L17 AC 62: an answer of another shape is refused as a whole', async () => {
  for (const more of [{ state: null }, { updatedAt: 'soon' }, { url: 'http://linear.app/x' }])
    await expect(
      api({ issue: { issue: issue(more) } }).directory.read('acc', 'x', signal),
    ).rejects.toMatchObject({ code: 'tasks.external_unparseable' });
});

it('L17 AC 40: each field is sent as Linear takes it', async () => {
  const { directory, calls } = api({
    update: { done: { success: true } },
    labels: ({ after }: Record<string, unknown>) => ({
      issueLabels: {
        nodes: after ? [{ id: 'l2', name: 'Needs Design' }] : [{ id: 'l1', name: 'Bug' }],
        pageInfo: { hasNextPage: !after, endCursor: after ? null : 'next' },
      },
    }),
  });
  const send = async (change: UpstreamValue) => {
    const target = { id: 'uuid-1', ref: 'linear:org-1:uuid-1', scopeId: 'team-1' };
    await directory.write?.change('acc', target, change, signal);
    return calls.at(-1)?.variables['input'];
  };
  expect(await send({ field: 'state', value: 's2' })).toEqual({ stateId: 's2' });
  expect(await send({ field: 'title', value: 'T' })).toEqual({ title: 'T' });
  expect(await send({ field: 'description', value: '**d**' })).toEqual({ description: '**d**' });
  expect(await send({ field: 'priority', value: 'low' })).toEqual({ priority: 4 });
  expect(await send({ field: 'due', value: null })).toEqual({ dueDate: null });
  expect(await send({ field: 'assignee', value: 'u1' })).toEqual({ assigneeId: 'u1' });
  // Labels go as a difference, so that one somebody added there meanwhile stays.
  expect(await send({ field: 'labels', add: ['needs-design'], remove: ['bug'] })).toEqual({
    addedLabelIds: ['l2'],
    removedLabelIds: ['l1'],
  });
  await expect(send({ field: 'labels', add: ['gone'], remove: [] })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
});

it('L17 AC 50: a comment carries the id it is found by', async () => {
  const { directory, calls } = api({
    comment: { done: { success: true } },
    findComment: ({ id }: Record<string, unknown>) => ({ comment: id === 'm1' ? { id } : null }),
  });
  const about = { issueId: 'uuid-1', ref: 'linear:org-1:uuid-1' };
  expect(
    await directory.write?.comment('acc', { ...about, text: 'Hi', marker: 'm1' }, signal),
  ).toBe('m1');
  expect(calls[0]?.variables).toEqual({ input: { id: 'm1', issueId: 'uuid-1', body: 'Hi' } });
  const find = (marker: string) =>
    directory.write?.findComment('acc', { ...about, marker, since: 0 }, signal);
  expect(await find('m1')).toBe('m1');
  expect(await find('m2')).toBeNull();
});

it('L17 AC 37: the filter of a link chooses what is imported', async () => {
  const { directory } = api({
    issue: { issue: issue() },
    self: { viewer: { id: 'u1', name: 'Ann' }, organization: { id: 'org-1' } },
  });
  const found = await directory.read('acc', 'x', signal);
  if (!found) throw new Error('no issue');
  const matches = (filter: object | string) =>
    directory.matches(
      'acc',
      found,
      typeof filter === 'string' ? filter : JSON.stringify(filter),
      signal,
    );
  expect(await matches('')).toBe(true);
  expect(await matches({ labels: ['bug'], assignee: 'me' })).toBe(true);
  expect(await matches({ labels: ['docs'] })).toBe(false);
  expect(await matches({ stateTypes: ['started'] })).toBe(false);
  for (const filter of ['{"team":"x"}', 'label = bug'])
    await expect(directory.checkFilter('acc', 'team-1', filter, signal)).rejects.toMatchObject({
      code: 'tasks.invalid_filter',
    });
});

it('L17 §5.10.2: the teams of an account are listed page by page', async () => {
  const team = (n: number) => ({ id: `t${n.toString()}`, key: `T${n.toString()}`, name: 'Team' });
  const { directory, calls } = api({
    teams: ({ after }: Record<string, unknown>) => ({
      teams: {
        nodes: after === null ? [team(1), team(2)] : [team(3)],
        pageInfo: { hasNextPage: after === null, endCursor: 'next' },
      },
    }),
  });
  expect(await directory.scopes('acc', 500, signal)).toEqual([team(1), team(2), team(3)]);
  expect(calls.map(({ variables }) => variables)).toEqual([
    { first: 250, after: null },
    { first: 250, after: 'next' },
  ]);
});
