import { dirname } from 'node:path';
import { expect, it } from 'vitest';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { Desktop } from './m4-fixture';
import { teamDesktop } from './m7-channels-fixture';
import { eventDesk, MINUTE, vendorDesktop, type Vendor } from './m7-events-fixture';
import { taskBoard, type TaskDesktop } from './m7-task-fixture';

const team = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));
const accountId = 'acc_01KDVDNA0047C4FEZDQK8YZGKA' as const;
const account = { id: 'jira', accountId } as const;

const STATUS = {
  todo: { id: '1', name: 'To Do', statusCategory: { key: 'new' } },
  done: { id: '3', name: 'Done', statusCategory: { key: 'done' } },
};
/** One project of a Jira site. The second site numbers its issues the same way. */
function site(login: string, now: () => number) {
  const state = { asked: [] as string[], moved: [] as unknown[] };
  const issues: Record<string, unknown>[] = [];
  const iso = () => new Date(now()).toISOString().replace('Z', '+0000');
  const vendor: Vendor = async (request, url) => {
    if (request.headers.get('authorization') !== `Basic ${Buffer.from(login).toString('base64')}`)
      return new Response(null, { status: 401 });
    const path = url.pathname.replace('/rest/api/3', '');
    state.asked.push(`${request.method} ${path}`);
    const headers = { date: new Date(now()).toUTCString() };
    const json = (value: unknown) => Response.json(value, { headers });
    if (path === '/myself') return json({ accountId: 'me', displayName: 'Koda' });
    if (path === '/project/search')
      return json({ values: [{ id: '900', key: 'WEB', name: 'Web' }], isLast: true });
    if (path === '/project/900') return json({ id: '900', key: 'WEB', name: 'Web' });
    if (path === '/project/900/statuses') return json([{ statuses: Object.values(STATUS) }]);
    if (path === '/user/assignable/search') return json([{ accountId: 'me', displayName: 'Koda' }]);
    if (path === '/label') return json({ values: [], isLast: true });
    if (path === '/search/jql') return json({ issues });
    if (path.endsWith('/comment')) return json({ comments: [] });
    if (path.endsWith('/transitions') && request.method === 'GET')
      return json({ transitions: [{ id: '31', to: { id: '3' } }] });
    const [, , id] = path.split('/');
    const issue = issues.find((row) => row['id'] === id || row['key'] === id);
    if (request.method === 'GET') return issue ? json(issue) : new Response('{}', { status: 404 });
    state.moved.push(await request.json());
    if (issue) {
      const fields = issue['fields'] as Record<string, unknown>;
      Object.assign(fields, { status: STATUS.done, updated: iso() });
    }
    return new Response(null, { status: 204 });
  };
  return {
    state,
    vendor,
    add(number: number, fields: object = {}) {
      issues.push({
        id: String(number),
        key: `WEB-${String(number)}`,
        fields: {
          summary: `Page ${String(number)}`,
          description: null,
          status: STATUS.todo,
          labels: [],
          created: iso(),
          updated: iso(),
          project: { id: '900' },
          ...fields,
        },
      });
    },
  };
}

async function jira() {
  const [email, token] = [`${makeCanary()}@example.com`, makeCanary()];
  const login = `${email}:${token}`;
  let board: TaskDesktop | undefined;
  const now = () => board?.t.clock.now() ?? 0;
  const [acme, other] = [site(login, now), site(login, now)];
  const { t, requests } = await vendorDesktop(
    async (): Promise<Desktop> => {
      board = await taskBoard(team);
      return board.t;
    },
    { 'acme.atlassian.net': acme.vendor, 'other.atlassian.net': other.vendor },
  );
  if (!board) throw new Error('no board');
  t.db
    .prepare(
      `insert into integration_accounts
         (id, integration_id, external_id, name, handle, auth_method, connected_at)
       values (?, 'jira', 'j1', 'Acme', 'acme', 'oauth-mcp', ?)`,
    )
    .run(accountId, t.clock.now());
  /** What the form of the app sends: one secret with its three parts (R4281). */
  async function credential(value: unknown) {
    const { secrets, integrations } = t.client;
    const { value: form } = await secrets.createForm({
      purposeKey: 'integrations.apiCredential',
      target: { kind: 'integration-connect', id: accountId },
      fields: [
        { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
    });
    await secrets.submitRequested({
      requestId: form.requestId,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    });
    return integrations.setApiCredential({ ...account, secretFormId: form.requestId } as never);
  }
  const at = (host: string) => ({ site: `https://${host}.atlassian.net`, email, token });
  return { t, d: board, requests, acme, other, email, token, at, credential, ...eventDesk(t) };
}

it('L17 AC 36, R4281: a project of Jira is imported and followed, and its login is nowhere', async () => {
  const x = await jira();
  await x.credential(x.at('acme'));
  const { client } = x.t;
  expect(await client.taskSources.scopes({ source: 'jira', accountId })).toEqual([
    { id: '900', key: 'WEB', name: 'Web' },
  ]);
  const { value: link } = await client.taskSources.create({
    source: 'jira',
    accountId,
    scopeId: '900',
    importMode: 'auto',
  });
  await client.taskSources.setTwoWay({ id: link.id, enabled: true, acknowledge: true });
  await x.pass(MINUTE);
  x.acme.add(1, { status: STATUS.done, resolution: { name: "Won't Do" } });
  x.acme.add(2);
  const tasks = () =>
    x.d.rows<{ id: string; external_key: string; state_id: string; external_ref: string }>(
      'select id, external_key, state_id, external_ref from tasks order by external_key',
    );
  await x.until(() => tasks().length === 2);
  expect(tasks()).toMatchObject([
    { external_key: 'WEB-1', state_id: 'cancelled' },
    { external_key: 'WEB-2', external_ref: 'jira:acme.atlassian.net:2' },
  ]);
  expect(x.d.rows('select source, resource from event_polls')).toEqual([
    { source: 'jira', resource: 'jira-project:900' },
  ]);
  await x.d.move(tasks()[1]?.id ?? '', 'done');
  await x.until(() => x.acme.state.moved.length === 1);
  expect(x.acme.state.moved).toEqual([{ transition: { id: '31' } }]);

  const refused: unknown = await x
    .credential({ ...x.at('acme'), site: 'https://acme.example.com' })
    .catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: 'integrations.api_credential_invalid' });
  assertCanaryFreeSync({
    markers: [x.email, x.token],
    roots: [dirname(x.t.db.name)],
    payloads: [
      refused,
      await client.taskSources.list({}),
      await client.integrations.get({ id: 'jira' }),
      await client.secrets.list({} as never),
      await Promise.all(tasks().map(({ id }) => x.d.get(id))),
      x.d.rows('select * from events'),
      x.d.rows('select * from kernel_meta'),
    ],
  });
});

it('R4281: a login for another site pauses the links and writes nothing there', async () => {
  const x = await jira();
  await x.credential(x.at('acme'));
  const { client } = x.t;
  x.acme.add(2);
  x.other.add(2, { summary: 'Somebody else' });
  const { value: link } = await client.taskSources.create({
    source: 'jira',
    accountId,
    scopeId: '900',
    importMode: 'manual',
  });
  await client.taskSources.setTwoWay({ id: link.id, enabled: true, acknowledge: true });
  const { value: task } = await client.tasks.importExternal({
    source: 'jira',
    accountId,
    ref: 'WEB-2',
  });
  expect(task.external?.linkId).toBe(link.id);
  await x.credential(x.at('other'));
  await x.d.move(task.id, 'done');
  await x.until(
    () => x.d.rows("select 1 from task_source_links where state = 'paused'").length === 1,
  );
  await x.pass(5 * MINUTE);
  expect(await client.taskSources.list({})).toMatchObject([
    { state: 'paused', pausedReason: 'scope_missing' },
  ]);
  expect(x.other.state.moved).toEqual([]);
  expect(x.acme.state.moved).toEqual([]);
  expect((await x.d.get(task.id)).title).toBe('Page 2');
});

it.each([
  ['no JSON', 'just-a-token-of-a-person'],
  ['no site', { email: 'ada@example.com', token: 'synthetic-token' }],
  ['another field', { site: 'https://acme.atlassian.net', email: 'a@b', token: 'x', note: '' }],
])('R4281: %s is refused before a request is made', async (_name, value) => {
  const x = await jira();
  await expect(x.credential(value)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  expect(x.requests).toEqual([]);
});
