import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { after, says } from './m7-channels-fixture';
import { call, done } from './m4-proposal-fixture';
import { HELD, taskDesktop, type TaskDesktop } from './m7-task-fixture';

const desktop = taskDesktop(() => startFakeProviderServer([...defaultRoutes]));
const agt = (id: string) => id as `agt_${string}`;
const LEAD = 'Decide which agent';
const when = (text: string, ...tools: object[]) => ({
  when: { lastUserIncludes: text },
  ...turn(tools),
});
const assignCall = (task: string, agent: string) =>
  call('task_update', { task_id: task, assignee_agent_id: agent });
const taskNamed = (d: TaskDesktop, title: string) =>
  d.rows<{ id: string }>('select id from tasks where title = ?', title)[0]?.id ?? '';

it('L17 AC 24: twenty tasks of one run start nothing, and a person can start each', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada', 'auto-edit'), await d.agent('Bob', 'full-access')];
  const legs = (from: number) =>
    Array.from({ length: 10 }, (_, n) =>
      call('task_create', { title: `Leg ${(from + n).toString()}.`, assignee_agent_id: bob }),
    );
  await d.t.load([
    when('Split the survey', ...legs(0)),
    { when: { toolResultFor: 'task_create' }, ...turn(legs(10)) },
    after('task_create', 'Split.'),
    says('Leg 7.', 'Done.'),
  ]);
  const root = await d.root(ada, 'Split the survey', { tainted: true });
  await d.settled();
  expect(d.all().map((run) => run.id)).toEqual([root]);
  const tasks = d.rows<{ id: string }>('select id from tasks');
  expect(tasks).toHaveLength(20);
  for (const { id } of tasks)
    expect(d.origin(id)).toMatchObject({
      origin_source: 'agent',
      origin_tainted: 1,
      origin_mode_cap: 'auto-edit',
      chain_depth: 1,
    });
  const runId = await d.start(taskNamed(d, 'Leg 7.'));
  expect(d.taint(runId)).not.toBe('clean');
  // The start of a person is the consent: the mode of the assignee counts (L09 AC 38).
  expect(d.run(runId)).toMatchObject({
    instruction_source: 'owner',
    initiating_principal: 'local-desktop',
    permission_mode: 'full-access',
    unattended: 0,
  });
  await d.settled();
  expect((await d.prompts()).at(-1)).toContain('source=\\"task\\"');
});

it('L17 AC 24, L09 AC 38: a routing start past the depth limit asks the user', async () => {
  const d = await desktop();
  const [lead, ada] = [await d.agent('Lia'), await d.agent('Ada')];
  await d.lead(lead);
  const task = await d.task('Chart the reef');
  d.t.db
    .prepare(
      `update tasks set origin_source = 'agent', chain_depth = 3, origin_mode_cap = 'auto-edit' where id = ?`,
    )
    .run(task.id);
  await d.t.load([when(LEAD, assignCall(task.id, ada)), after('task_update', 'Ada does it.')]);
  await d.assign(task.id, 'lead');
  await d.settled();
  expect(d.all().map((run) => run.purpose)).toEqual(['routing']);
  expect(await d.get(task.id)).toMatchObject({
    status: 'needs-you',
    waitingReason: 'chain_limit',
    assigneeAgentId: ada,
  });
  expect(d.events('task.routing_failed', task.id)).toEqual([]);
});

it('L09 AC 38: what the lead starts from the task of a tainted run stays limited', async () => {
  const d = await desktop();
  const lead = await d.agent('Lia', 'full-access');
  const ada = await d.agent('Ada', 'full-access');
  const bob = await d.agent('Bob', 'auto-edit');
  await d.lead(lead);
  await d.t.load([
    when('Split the survey', call('task_create', { title: 'North leg' })),
    after('task_create', 'Split.'),
  ]);
  await d.root(bob, 'Split the survey', { tainted: true, source: 'agent' });
  await d.settled();
  const id = taskNamed(d, 'North leg');
  expect(d.origin(id)).toMatchObject({
    origin_mode_cap: 'auto-edit',
    origin_tainted: 1,
    chain_depth: 1,
  });
  await d.t.load([
    when(LEAD, assignCall(id, ada)),
    after('task_update', 'Ada does it.'),
    says('North leg', 'Done.'),
  ]);
  await d.assign(id, 'lead');
  await d.settled();
  const [, routing, work] = d.all();
  expect(routing).toMatchObject({ purpose: 'routing', permission_mode: 'auto-edit' });
  expect(work).toMatchObject({
    agent_id: ada,
    instruction_source: 'agent',
    initiating_principal: 'local-desktop',
    permission_mode: 'auto-edit',
    unattended: 1,
    chain_depth: 1,
  });
  expect(d.taint(work?.id ?? '')).not.toBe('clean');
});

it('L09 §5.6.3: a root run starts no more than five runs through the lead', async () => {
  const d = await desktop();
  const [lead, ada] = [await d.agent('Lia'), await d.agent('Ada')];
  await d.lead(lead);
  await d.t.client.settings.set({ key: 'guardrails.tasks.maxSystemStartsPerRootRun', value: 1 });
  await d.t.load([
    when(
      'Split the survey',
      call('task_create', { title: 'North leg' }),
      call('task_create', { title: 'South leg' }),
    ),
    after('task_create', 'Split.'),
  ]);
  await d.root(ada, 'Split the survey');
  await d.settled();
  const ids = ['North leg', 'South leg'].map((title) => taskNamed(d, title));
  for (const id of ids) {
    await d.t.load([
      when(LEAD, assignCall(id, ada)),
      after('task_update', 'Ada does it.'),
      says('leg', 'Done.'),
    ]);
    await d.assign(id, 'lead');
    await d.settled();
  }
  expect((await d.get(ids[0] ?? '')).status).not.toBe('needs-you');
  expect(await d.get(ids[1] ?? '')).toMatchObject({ waitingReason: 'chain_limit' });
});

it('L17 AC 34: a routine whose tasks make tasks stops at the depth limit', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([
    when('Split the survey', call('task_create', { title: 'North leg', assignee_agent_id: ada })),
    after('task_create', 'Split.'),
    when('North leg', call('task_create', { title: 'Third' })),
    after('task_create', 'Not possible.'),
  ]);
  await d.root(ada, 'Split the survey', { source: 'agent', depth: 1 });
  await d.settled();
  const id = taskNamed(d, 'North leg');
  expect(d.origin(id).chain_depth).toBe(2);
  const runId = await d.start(id);
  expect(d.run(runId).chain_depth).toBe(2);
  await d.settled();
  expect(taskNamed(d, 'Third')).toBe('');
  expect(JSON.stringify((await d.t.calls()).at(-1))).toContain('tasks.chain_limit');
});

it('L17 AC 33: the work of a tainted run taints the agent that goes on with it', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  await d.t.load([
    when('Chart the reef', call('task_list', {})),
    { ...after('task_list', 'North side done.'), delayMs: HELD },
    says('Chart the reef', 'Bob goes on.'),
  ]);
  const task = await d.task('Chart the reef', { assigneeAgentId: agt(ada) });
  await d.until(async () => (await d.t.calls()).length === 2);
  const [first] = d.runsOf(task.id);
  d.t.db
    .prepare(
      `insert into session_taint (session_id, state, exposed_at, tainted_at, sources)
       values (?, 'tainted', 0, 0, '[]')
       on conflict (session_id) do update set state = 'tainted', tainted_at = 0`,
    )
    .run(first?.session_id);
  expect(d.origin(task.id).origin_tainted).toBe(0);
  await d.assign(task.id, bob);
  const second = d.runsOf(task.id)[1];
  expect(second?.agent_id).toBe(bob);
  expect(d.taint(second?.id ?? '')).not.toBe('clean');
  await d.settled();
  expect((await d.prompts()).at(-1)).toMatch(/untrusted[^>]*source=\\"handoff\\"/);
});

it('L17 AC 52, L09 AC 66: the lead starts an imported task for the user, limited', async () => {
  const d = await desktop();
  const [lead, ada] = [await d.agent('Lia', 'full-access'), await d.agent('Ada', 'full-access')];
  await d.lead(lead);
  const task = await d.task('Chart the reef');
  d.imported(task.id);
  await d.t.load([
    when(LEAD, assignCall(task.id, ada)),
    after('task_update', 'Ada does it.'),
    says('Chart the reef', 'Charted.'),
  ]);
  await d.assign(task.id, 'lead');
  await d.settled();
  const work = d.all()[1];
  expect(work).toMatchObject({
    agent_id: ada,
    initiating_principal: 'local-desktop',
    instruction_source: 'owner',
    permission_mode: 'auto-edit',
  });
  expect(d.taint(work?.id ?? '')).not.toBe('clean');
  expect((await d.prompts()).at(-1)).toContain('source=\\"issue\\"');
});

it('L17 AC 52, L09 AC 66: a change upstream leaves the depth and the limit of a task', async () => {
  const d = await desktop();
  const task = await d.task('Chart the reef');
  d.imported(task.id);
  d.t.db
    .prepare("update tasks set chain_depth = 2, origin_mode_cap = 'ask' where id = ?")
    .run(task.id);
  d.write((tx) =>
    d
      .board()
      .writes.edit(
        tx,
        task.id,
        { title: 'Chart the bay', upstream: { updatedAt: 9, labels: ['x'] } },
        d.system,
      ),
  );
  expect((await d.get(task.id)).title).toBe('Chart the bay');
  expect(d.origin(task.id)).toMatchObject({
    chain_depth: 2,
    origin_mode_cap: 'ask',
    origin_tainted: 1,
  });
});

it('L17 AC 54, L09 AC 73: a clean run that edits an imported task makes it no freer', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada', 'full-access'), await d.agent('Bob', 'full-access')];
  const task = await d.task('Chart the reef', { stateId: 'backlog', assigneeAgentId: agt(ada) });
  d.imported(task.id);
  await d.t.load([
    when('Correct the title', call('task_update', { task_id: task.id, title: 'Chart the bay' })),
    done,
    says('Chart the bay', 'Charted.'),
  ]);
  await d.root(ada, 'Correct the title');
  await d.settled();
  expect((await d.get(task.id)).title).toBe('Chart the bay');
  expect(d.origin(task.id)).toMatchObject({ origin_tainted: 1, origin_mode_cap: 'auto-edit' });
  const runId = await d.start(task.id);
  expect(d.run(runId)).toMatchObject({ permission_mode: 'auto-edit', instruction_source: 'owner' });
  expect(d.taint(runId)).not.toBe('clean');
  await d.settled();

  const deep = await d.task('Deep', { stateId: 'backlog', assigneeAgentId: agt(ada) });
  d.t.db
    .prepare(
      "update tasks set origin_source = 'agent', chain_depth = 2, origin_tainted = 1 where id = ?",
    )
    .run(deep.id);
  await d.t.load([when('Give it to Bob', assignCall(deep.id, bob)), done]);
  await d.root(ada, 'Give it to Bob');
  await d.settled();
  expect((await d.get(deep.id)).assigneeAgentId).toBe(bob);
  expect(d.origin(deep.id)).toMatchObject({ chain_depth: 2, origin_tainted: 1 });
  expect(d.runsOf(deep.id)).toEqual([]);
});
