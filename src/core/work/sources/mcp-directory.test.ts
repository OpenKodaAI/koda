import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { jiraMcp } from './jira-mcp';
import { linearMcp } from './linear-mcp';
import { syncFixture, USER } from './testing';

/** Answers in the shape the servers are known to give. No vendor was asked for them. */

const signal = new AbortController().signal;
const wrap = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
type Call = { tool: string; args: Record<string, unknown> };
function server(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  const read = (_account: string, tool: string, args: Record<string, unknown>) => {
    calls.push({ tool, args });
    const answer = answers[tool];
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(answer);
  };
  return { calls, read };
}

const sites = (...ids: string[]) =>
  wrap(ids.map((id) => ({ id, url: 'https://acme.atlassian.net', name: 'acme', scopes: [] })));
const ONE = { getAccessibleAtlassianResources: sites('cloud-1', 'cloud-1') };
const linearIssue = (n = 1, more: Record<string, unknown> = {}) => ({
  id: `ENG-${n.toString()}`,
  title: `Issue ${n.toString()}`,
  description: 'As *reported*',
  url: `https://linear.app/acme/issue/ENG-${n.toString()}/issue-${n.toString()}`,
  priority: { value: 2, name: 'High' },
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  archivedAt: null,
  dueDate: '2026-12-24',
  status: 'In Review',
  statusType: 'started',
  labels: ['Bug'],
  assignee: 'Ann',
  assigneeId: 'u1',
  team: 'Web',
  teamId: 'team-1',
  ...more,
});
const jiraIssue = (n = 1, more: Record<string, unknown> = {}) => ({
  id: `1000${n.toString()}`,
  key: `WEB-${n.toString()}`,
  self: `https://acme.atlassian.net/rest/api/3/issue/1000${n.toString()}`,
  fields: {
    summary: `Issue ${n.toString()}`,
    description: { type: 'doc', version: 1, content: [] },
    status: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
    priority: { name: 'High' },
    labels: ['Bug'],
    created: '2026-12-01T10:00:00.000+0000',
    updated: '2026-12-02T10:00:00.000+0000',
    project: { id: '900', name: 'Web' },
    comment: {
      comments: [
        {
          id: 'c1',
          author: { displayName: 'Ann' },
          body: null,
          created: '2026-12-02T09:00:00.000+0000',
        },
      ],
    },
  },
  ...more,
});

it('L17 AC 47: an issue of Linear is read from the answers of its tools', async () => {
  const { read, calls } = server({
    get_issue: wrap(linearIssue()),
    list_comments: wrap([{ id: 'c1', body: 'Hi', createdAt: '2026-12-02T09:00:00Z' }]),
    list_issues: { content: [], structuredContent: { issues: [linearIssue(), linearIssue(2)] } },
  });
  const linear = linearMcp(read);
  expect(await linear.read('acc', 'eng-1', signal)).toMatchObject({
    id: 'ENG-1',
    ref: 'linear:acme:ENG-1',
    key: 'ENG-1',
    scopeId: 'team-1',
    state: { id: 'In Review', name: 'In Review', type: 'started' },
    priority: 'high',
    labels: ['Bug'],
    due: '2026-12-24',
    assignee: { id: 'u1', name: 'Ann' },
    comments: [{ id: 'c1', author: 'Linear', text: 'Hi' }],
  });
  expect(await linear.scope('acc', 'Web', signal)).toEqual({
    id: 'team-1',
    name: 'Web',
    states: [{ id: 'In Review', name: 'In Review', type: 'started' }],
    users: [{ id: 'u1', name: 'Ann' }],
  });
  const query = { text: 'login', scopeId: 'team-1', limit: 1 };
  expect(await linear.find('acc', query, signal)).toHaveLength(1);
  expect(calls.at(-1)).toEqual({
    tool: 'list_issues',
    args: { limit: 1, query: 'login', team: 'team-1' },
  });
  expect(linear.write).toBeUndefined();
});

it('L17 AC 47: an issue of Jira is read from the answers of its tools', async () => {
  const { read, calls } = server({
    ...ONE,
    getJiraIssue: wrap(jiraIssue()),
    searchJiraIssuesUsingJql: wrap({ issues: { nodes: [jiraIssue(), jiraIssue(2)] } }),
  });
  const jira = jiraMcp(read);
  expect(await jira.read('acc', 'WEB-1', signal)).toMatchObject({
    id: '10001',
    ref: 'jira:acme.atlassian.net:10001',
    url: 'https://acme.atlassian.net/browse/WEB-1',
    scopeId: '900',
    priority: 'high',
    comments: [{ id: 'c1', author: 'Ann' }],
  });
  await jira.find('acc', { text: 'a "b', scopeId: '900', limit: 5 }, signal);
  expect(calls.at(-1)?.args['jql']).toBe(
    'project = "900" AND text ~ "a \\"b" ORDER BY updated DESC',
  );
  expect(await jira.scope('acc', '900', signal)).toMatchObject({ id: '900', name: 'Web' });
  await expect(jira.checkFilter('acc', '900', 'a = 1) OR (b = 2', signal)).rejects.toMatchObject({
    code: 'tasks.invalid_filter',
  });
});

it.each([
  ['prose', { content: [{ type: 'text', text: 'Here is the issue: ENG-1' }] }],
  ['nothing', { content: [] }],
  ['no state', wrap(linearIssue(1, { status: undefined }))],
  ['no time', wrap(linearIssue(1, { updatedAt: 'yesterday' }))],
  ['another protocol', wrap(linearIssue(1, { url: 'javascript:alert(1)' }))],
  ['no result', 'text'],
])('L17 AC 47: an answer with %s is refused as a whole', async (_name, answer) => {
  const linear = linearMcp(server({ get_issue: answer, list_comments: wrap([]) }).read);
  await expect(linear.read('acc', 'ENG-1', signal)).rejects.toMatchObject({
    code: 'tasks.external_unparseable',
  });
});

it('L17 AC 47: an address outside of the site names no issue of Jira', async () => {
  const self = 'https://api.example.com/rest/api/3/issue/10001';
  const jira = jiraMcp(server({ ...ONE, getJiraIssue: wrap(jiraIssue(1, { self })) }).read);
  await expect(jira.read('acc', 'WEB-1', signal)).rejects.toMatchObject({
    code: 'tasks.external_unparseable',
  });
});

it('L17 AC 47: a tool that failed is no missing issue', async () => {
  const failed = { isError: true, content: [{ type: 'text', text: 'Entity not found' }] };
  const linear = linearMcp(server({ get_issue: failed }).read);
  await expect(linear.read('acc', 'ENG-1', signal)).rejects.toMatchObject({
    code: 'mcp.tool_error',
  });
  const away = linearMcp(server({ get_issue: new KodaError('mcp.not_running') }).read);
  await expect(away.read('acc', 'ENG-1', signal)).rejects.toMatchObject({
    code: 'mcp.not_running',
  });
});

it('L17 §5.10.8: a task that came over MCP goes on over the API under its real name', async () => {
  const t = migratedTestDb();
  const at = new Date(t.clock.now()).toISOString();
  const states = { status: 'Todo', statusType: 'unstarted', createdAt: at, updatedAt: at };
  const tools = server({
    get_issue: wrap(linearIssue(1, states)),
    list_comments: wrap([]),
    list_issues: wrap([linearIssue(1, states)]),
  });
  const s = syncFixture(t, { linearMcp: linearMcp(tools.read) });
  const account = s.account({ api: false });
  const link = await s.link(account);
  const task = await s.import(account, 'ENG-1');
  expect(s.row(task)).toMatchObject({ external_ref: 'linear:acme:ENG-1', external_link_id: link });
  await s.after(1_000);
  s.tracker.add('i1', { title: 'Over the API' });
  const found = s.accounts.find(({ id }) => id === account);
  if (found) found.api = true;
  s.sync.accountsChanged();
  await s.quiet();
  expect(s.row(task)).toMatchObject({ external_ref: 'linear:org-1:i1', title: 'Over the API' });
  const [view] = await s.sources.list({}, USER);
  expect(view?.stateMap.in).toMatchObject({ 'st-todo': 'planned', 'st-done': 'done' });
  await s.sources.setTwoWay({ id: link, enabled: true, acknowledge: true }, USER);
  await s.tasks.move({ id: task, stateId: 'done', beforeId: null }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').state.id).toBe('st-done');
  await s.sync.stop();
  t.close();
});

it('L17 §5.10.8: teams and projects are listed when the server lists them', async () => {
  const teams = wrap({ teams: [{ id: 'team-1', name: 'Web', icon: 'Globe' }] });
  expect(await linearMcp(server({ list_teams: teams }).read).scopes('acc', 500, signal)).toEqual([
    { id: 'team-1', key: null, name: 'Web' },
  ]);
  const projects = wrap({ values: [{ id: '900', key: 'WEB', name: 'Web' }], isLast: true });
  const jira = server({ ...ONE, listJiraProjects: projects });
  expect(await jiraMcp(jira.read).scopes('acc', 500, signal)).toEqual([
    { id: '900', key: 'WEB', name: 'Web' },
  ]);
  expect(jira.calls.at(-1)?.args).toEqual({ cloudId: 'cloud-1', maxResults: 50 });
  const odd = server({
    ...ONE,
    list_teams: wrap('two teams'),
    listJiraProjects: { isError: true },
  });
  expect(await linearMcp(odd.read).scopes('acc', 500, signal)).toEqual([]);
  expect(await jiraMcp(odd.read).scopes('acc', 500, signal)).toEqual([]);
  const down = server({ list_teams: new KodaError('net.unreachable') });
  await expect(linearMcp(down.read).scopes('acc', 500, signal)).rejects.toMatchObject({
    code: 'net.unreachable',
  });
});

it('L17 §5.10.8: a call to Jira names the site, and several sites need the credential for the API', async () => {
  const { read, calls } = server({ ...ONE, getJiraIssue: wrap(jiraIssue()) });
  const jira = jiraMcp(read);
  await jira.read('acc', 'WEB-1', signal);
  await jira.read('acc', 'WEB-1', signal);
  expect(calls.map(({ tool }) => tool)).toEqual([
    'getAccessibleAtlassianResources',
    'getJiraIssue',
    'getJiraIssue',
  ]);
  expect(calls.at(-1)?.args).toMatchObject({ cloudId: 'cloud-1', issueIdOrKey: 'WEB-1' });

  const two = server({ getAccessibleAtlassianResources: sites('cloud-1', 'cloud-2') });
  await expect(jiraMcp(two.read).read('acc', 'WEB-1', signal)).rejects.toMatchObject({
    code: 'integrations.api_credential_required',
  });
  const none = server({ getAccessibleAtlassianResources: sites() });
  await expect(jiraMcp(none.read).read('acc', 'WEB-1', signal)).rejects.toMatchObject({
    code: 'integrations.scope_missing',
  });
});
