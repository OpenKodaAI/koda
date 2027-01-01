import { expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import { jiraDirectory } from './jira-directory';
import type { JiraRequest, UpstreamValue } from './ports';

const signal = new AbortController().signal;
const SITE = 'acme.atlassian.net';
/** Answers by `METHOD path`. */
function api(answers: Record<string, unknown>) {
  const calls: JiraRequest[] = [];
  const jira = (_account: string, request: JiraRequest): Promise<unknown> => {
    calls.push(request);
    const answer = answers[`${request.method ?? 'GET'} ${request.path.replace('/rest/api/3', '')}`];
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(
      typeof answer === 'function' ? (answer as (r: JiraRequest) => unknown)(request) : answer,
    );
  };
  return { calls, directory: jiraDirectory({ jira, jiraSite: () => SITE }) };
}
const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const text = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });
const issue = (fields: Record<string, unknown> = {}) => ({
  id: '10001',
  key: 'WEB-7',
  fields: {
    summary: 'Login fails',
    description: doc(text('As reported')),
    status: { id: '10002', name: 'Done', statusCategory: { key: 'done' } },
    resolution: { name: "Won't Do" },
    priority: { name: 'Highest' },
    labels: ['Bug'],
    duedate: '2026-12-24',
    assignee: { accountId: 'u1', displayName: 'Ann' },
    created: '2026-12-01T10:00:00.000+0100',
    updated: '2026-12-02T10:00:00.000+0100',
    project: { id: '900' },
    ...fields,
  },
  changelog: {
    histories: [
      { created: '2026-12-02T10:00:00.000+0100', items: [{ field: 'status', fieldId: 'status' }] },
    ],
  },
});
const comment = (id: string, created: string, marker?: string) => ({
  id,
  author: { displayName: 'Ann' },
  body: doc(text(`Comment ${id}`)),
  created,
  ...(marker ? { properties: [{ key: 'koda.outbox', value: marker }] } : {}),
});

it('L17 AC 36: an issue of Jira is read with its ADF as Markdown and its resolution', async () => {
  const { directory, calls } = api({
    'GET /issue/WEB-7': issue(),
    'GET /issue/10001/comment': {
      comments: [
        comment('2', '2026-12-02T09:00:00.000+0100', 'obx_1'),
        comment('1', '2026-12-02T08:00:00.000+0100'),
      ],
    },
  });
  expect(await directory.read('acc', 'WEB-7', signal)).toMatchObject({
    id: '10001',
    ref: `jira:${SITE}:10001`,
    url: `https://${SITE}/browse/WEB-7`,
    scopeId: '900',
    description: 'As reported',
    state: { id: '10002', type: 'done', resolution: "Won't Do" },
    priority: 'urgent',
    due: '2026-12-24',
    updatedAt: Date.parse('2026-12-02T09:00:00Z'),
    times: { state: Date.parse('2026-12-02T09:00:00Z') },
    comments: [
      { id: '1', text: 'Comment 1' },
      { id: '2', marker: 'obx_1' },
    ],
  });
  expect(calls[1]?.query).toMatchObject({ orderBy: '-created', expand: 'properties' });
});

it('L17 AC 36: search asks with JQL that a word of the user cannot leave', async () => {
  const { directory, calls } = api({
    'POST /search/jql': {
      issues: [{ id: '1', key: 'WEB-1', fields: { summary: 'One', status: { name: 'Open' } } }],
    },
  });
  const jql = () => (calls.at(-1)?.json as { jql: string }).jql;
  const find = (words: string) =>
    directory.find('acc', { text: words, scopeId: '900', limit: 5 }, signal);
  expect(await find('a" OR project = "HR')).toMatchObject([{ key: 'WEB-1', state: 'Open' }]);
  expect(jql()).toBe('project = "900" AND text ~ "a\\" OR project = \\"HR" ORDER BY updated DESC');
  await find(`https://${SITE}/browse/WEB-7`);
  expect(jql()).toContain('key = "WEB-7"');
  const missing = api({ 'POST /search/jql': new KodaError('rpc.invalid_input') });
  const query = { text: 'WEB-9', limit: 5 };
  expect(await missing.directory.find('acc', query, signal)).toEqual([]);
  await expect(
    missing.directory.find('acc', { text: 'words', limit: 5 }, signal),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
});

it('L17 AC 40: a state goes through a transition, and a workflow without one says so', async () => {
  const { directory, calls } = api({
    'GET /issue/10001/transitions': { transitions: [{ id: '31', to: { id: '3' } }] },
    'POST /issue/10001/transitions': {},
  });
  const target = { id: '10001', ref: `jira:${SITE}:10001`, scopeId: '900' };
  const move = (value: string) =>
    directory.write?.change('acc', target, { field: 'state', value }, signal);
  expect(await move('3')).toBeNull();
  expect(calls.at(-1)).toMatchObject({ site: SITE, json: { transition: { id: '31' } } });
  expect(await move('4')).toBe('tasks.no_transition');
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
});

it('L17 AC 40: each field is sent as Jira takes it, to the site of the issue', async () => {
  const { directory, calls } = api({
    'PUT /issue/10001': {},
    'GET /issue/10001': { fields: { labels: ['Bug', 'Mine'] } },
    'GET /label': { values: ['Bug', 'Docs'], isLast: true },
  });
  const send = async (change: UpstreamValue) => {
    const target = { id: '10001', ref: `jira:${SITE}:10001`, scopeId: '900' };
    await directory.write?.change('acc', target, change, signal);
    expect(calls.at(-1)?.site).toBe(SITE);
    return calls.at(-1)?.json;
  };
  expect(await send({ field: 'priority', value: 'urgent' })).toEqual({
    fields: { priority: { name: 'Highest' } },
  });
  expect(await send({ field: 'priority', value: 'none' })).toEqual({ fields: { priority: null } });
  expect(await send({ field: 'due', value: '2026-12-31' })).toEqual({
    fields: { duedate: '2026-12-31' },
  });
  expect(await send({ field: 'description', value: 'Hi' })).toMatchObject({
    fields: { description: doc(text('Hi')) },
  });
  expect(await send({ field: 'labels', add: ['docs'], remove: ['bug'] })).toEqual({
    update: { labels: [{ add: 'Docs' }, { remove: 'Bug' }] },
  });
  await expect(send({ field: 'labels', add: ['new'], remove: [] })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
});

it('L17 AC 50: a comment of Jira is found again by its property, on any page', async () => {
  const page = (from: number) =>
    Array.from({ length: 100 }, (_, n) =>
      comment((from + n).toString(), '2026-12-02T09:00:00Z', from + n === 142 ? 'm1' : undefined),
    );
  const { directory, calls } = api({
    'POST /issue/10001/comment': { id: '142' },
    'GET /issue/10001/comment': ({ query }: JiraRequest) => ({
      comments: page(Number(query?.['startAt'])),
    }),
  });
  const about = { issueId: '10001', ref: `jira:${SITE}:10001`, marker: 'm1' };
  expect(await directory.write?.comment('acc', { ...about, text: 'Hi' }, signal)).toBe('142');
  expect(calls[0]?.json).toMatchObject({ properties: [{ key: 'koda.outbox', value: 'm1' }] });
  const since = Date.parse('2026-12-02T08:00:00Z');
  expect(await directory.write?.findComment('acc', { ...about, since }, signal)).toBe('142');
  // Comments from before the attempt end the search.
  const late = { ...about, marker: 'none', since: Date.parse('2026-12-02T10:00:00Z') };
  const before = calls.length;
  expect(await directory.write?.findComment('acc', late, signal)).toBeNull();
  expect(calls).toHaveLength(before + 1);
});

it('L17 §2.2.1: a filter is one clause inside the project', async () => {
  const { directory, calls } = api({ 'POST /search/jql': { issues: [] } });
  await directory.checkFilter('acc', '900', 'labels = "a) OR (b" AND status != Done', signal);
  expect((calls[0]?.json as { jql: string }).jql).toBe(
    'project = "900" AND (labels = "a) OR (b" AND status != Done)',
  );
  for (const filter of ['a = 1) OR (b = 2', 'a = 1 ORDER BY key', 'a = "open'])
    await expect(directory.checkFilter('acc', '900', filter, signal)).rejects.toMatchObject({
      code: 'tasks.invalid_filter',
    });
});

it('L17 §5.10.2: the projects of an account are listed page by page', async () => {
  const project = (n: number) => ({ id: n.toString(), key: `P${n.toString()}`, name: 'Project' });
  const { directory, calls } = api({
    'GET /project/search': ({ query }: JiraRequest) => ({
      values: query?.['startAt'] === '0' ? [project(1), project(2)] : [project(3)],
      isLast: query?.['startAt'] !== '0',
    }),
  });
  expect(await directory.scopes('acc', 500, signal)).toEqual([project(1), project(2), project(3)]);
  expect(calls.map(({ query }) => query?.['startAt'])).toEqual(['0', '2']);
});
