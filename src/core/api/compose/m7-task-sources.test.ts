import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { MINUTE } from './m7-events-fixture';
import { linearWebhook, trigger } from './m7-linear-fixture';
import { sourcesDesktop } from './m7-task-sources-fixture';

const desktop = sourcesDesktop(() => startFakeProviderServer([...defaultRoutes]));

it('L17 AC 35: an issue of Linear becomes a task from outside, once', async () => {
  const x = await desktop();
  expect(await x.t.client.taskSources.scopes({ source: 'linear', accountId: x.accountId })).toEqual(
    [{ id: 'T1', key: 'ENG', name: 'Engineering' }],
  );
  const comments = Array.from({ length: 25 }, (_, n) => ({
    id: `c${String(n)}`,
    body: `Note ${String(n)}`,
    createdAt: new Date(x.t.clock.now() - (25 - n) * MINUTE).toISOString(),
    user: { id: 'u1', name: 'Anna' },
  }));
  const task = await x.imported(12, { comments: { nodes: comments.reverse() } });
  expect(task).toMatchObject({
    title: 'Tide table 12',
    source: 'linear',
    priority: 'high',
    labels: ['bug'],
    external: { key: 'ENG-12', url: 'https://linear.app/x/issue/ENG-12', sync: 'synced' },
  });
  expect(x.d.origin(task.id)).toMatchObject({
    origin_source: 'owner',
    origin_tainted: 1,
    origin_mode_cap: 'auto-edit',
    chain_depth: 0,
  });
  const told = x.d.rows<{ text: string }>(
    "select text from task_events where task_id = ? and actor_kind = 'external' and text is not null",
    task.id,
  );
  expect(told).toHaveLength(20);
  expect(told.map(({ text }) => text)).toContain('Note 24');
  await expect(
    x.t.client.tasks.importExternal({
      source: 'linear',
      accountId: x.accountId,
      ref: 'https://linear.app/x/issue/ENG-12/tide-table',
    }),
  ).rejects.toMatchObject({
    code: 'tasks.already_imported',
    data: { message: { params: { taskId: task.id } } },
  });
  expect(x.d.all()).toEqual([]);
});

it('L17 AC 37, L18 AC 50, L25 AC 30: a new issue is one task, by poll and by webhook, over one poll', async () => {
  const x = await desktop();
  const ada = await x.d.agent('Ada');
  x.api.add(1);
  await x.pass(MINUTE);
  const link = await x.link({ defaultAssigneeAgentId: ada as never });
  for (const event of ['issue.created', 'issue.status_changed', 'comment.created'])
    await x.watch(ada, trigger(x.accountId, event));
  const hook = await linearWebhook(x.t, x.accountId);
  await x.pass(MINUTE);
  const polls = () =>
    x.t.db.prepare("select source, resource from event_polls where source = 'linear'").all();
  expect(polls()).toEqual([{ source: 'linear', resource: 'linear-team:T1' }]);
  const changes = () => x.api.state.asked.filter((name) => name === 'KodaChanges').length;
  const before = changes();
  await x.pass(3 * MINUTE);
  // The webhook is not proven yet, so it polls each minute, and once for everybody.
  expect(changes() - before).toBe(3);
  expect(await x.t.client.eventSubscriptions.list({})).toMatchObject([
    { usedBy: { taskLinkIds: [link.id] } },
  ]);

  const made = x.api.add(2);
  const body = { action: 'create', type: 'Issue', data: { id: made.id } };
  expect(await hook.deliver(body)).toBe(202);
  expect(await hook.deliver(body)).toBe(202);
  await x.pass(20 * MINUTE);
  const tasks = x.d.rows<{ id: string; external_key: string; assignee_agent_id: string }>(
    'select id, external_key, assignee_agent_id from tasks',
  );
  // The one that was there before the link waits for the person.
  expect(tasks).toMatchObject([{ external_key: 'ENG-2', assignee_agent_id: ada }]);
  // The triggers started runs, and the assignment by the link did not.
  expect(x.d.runsOf(tasks[0]?.id ?? '')).toEqual([]);
  expect(
    x.t.db
      .prepare("select kind from inbox_items where title_key = 'inbox.task_assigned_on_import'")
      .all(),
  ).toEqual([{ kind: 'notice' }]);
});

it('L17 AC 40: a move of a person is sent once, and the next poll changes nothing', async () => {
  const x = await desktop();
  const link = await x.link();
  const issue = x.api.add(3);
  const [{ id }] = await x.tasks(1);
  await x.twoWay(link.id);
  await x.d.move(id, 'in-review');
  expect((await x.d.get(id)).external?.sync).toBe('pending');
  await x.until(() => x.outbox().some(({ state }) => state === 'sent'));
  expect(x.api.state.changes).toEqual([{ stateId: 's4' }]);
  expect(issue.state.name).toBe('In Review');
  expect((await x.d.get(id)).external?.sync).toBe('synced');
  const history = () => x.d.rows('select * from task_events where task_id = ?', id).length;
  const events = history();
  await x.pass(5 * MINUTE);
  expect(x.api.state.changes).toHaveLength(1);
  expect(history()).toBe(events);
  expect(x.outbox()).toMatchObject([{ field: 'state', state: 'sent' }]);
});

it('L17 AC 46: an issue that was archived there is closed here', async () => {
  const x = await desktop();
  await x.link();
  const issue = x.api.add(4);
  const [{ id }] = await x.tasks(1);
  issue.archivedAt = issue.updatedAt = new Date(x.t.clock.now()).toISOString();
  await x.until(() => x.d.codes(id).includes('::external:deleted'));
  expect(x.d.rows('select state_id from tasks')).toEqual([{ state_id: 'cancelled' }]);
});

it('L18 AC 74: under the kill switch a delivery still becomes a task, and nothing is sent', async () => {
  const x = await desktop();
  const link = await x.link();
  const hook = await linearWebhook(x.t, x.accountId);
  await x.twoWay(link.id);
  await x.t.client.guardrails.engageKillSwitch({});
  const issue = x.api.add(5);
  expect(await hook.deliver({ action: 'create', type: 'Issue', data: { id: issue.id } })).toBe(202);
  const [{ id, external_key: key }] = await x.tasks(1);
  expect(key).toBe('ENG-5');
  await x.d.move(id, 'done');
  await x.pass(10 * MINUTE);
  expect(x.api.state.changes).toEqual([]);
  expect(x.outbox()).toMatchObject([{ state: 'pending' }]);
  await x.t.client.guardrails.releaseKillSwitch({ confirm: true });
  await x.until(() => x.outbox().some(({ state }) => state === 'sent'));
  expect(x.api.state.changes).toEqual([{ stateId: 's5' }]);
});

it('L17 AC 61: removing the account leaves the tasks, one notice, and no poll or timer', async () => {
  const x = await desktop();
  const link = await x.link();
  for (const number of [1, 2, 3]) x.api.add(number);
  const tasks = await x.tasks(3);
  await x.twoWay(link.id);
  await x.t.client.guardrails.engageKillSwitch({});
  await x.d.move(tasks[0].id, 'done');
  await x.d.move(tasks[1]?.id ?? '', 'done');
  expect(x.outbox()).toHaveLength(2);
  await x.t.client.integrations.disconnectAccount({ ...x.account } as never);
  await x.pass(MINUTE);
  expect(x.outbox()).toEqual([]);
  expect(await x.t.client.taskSources.list({})).toEqual([]);
  const left = await Promise.all(tasks.map(({ id }) => x.d.get(id)));
  expect(left).toHaveLength(3);
  // The address is kept, and nothing follows it any more.
  for (const task of left) {
    expect(task.external).toMatchObject({ sync: 'disconnected' });
    expect(task.external).not.toHaveProperty('linkId');
  }
  const items = x.t.db
    .prepare("select title_params, count from inbox_items where href = '/settings/tasks'")
    .all() as { title_params: string; count: number }[];
  expect(items.map((item) => JSON.parse(item.title_params) as object)).toEqual([
    { source: 'Linear', scope: 'Engineering', count: 2 },
  ]);
  for (const table of ['event_polls', 'task_source_links'])
    expect(x.d.rows(`select * from ${table}`)).toEqual([]);
  expect(x.d.rows("select * from sync_jobs where kind = 'task-sync'")).toEqual([]);
  const asked = x.requests.length;
  await x.pass(60 * MINUTE);
  expect(x.requests.length).toBe(asked);
});
