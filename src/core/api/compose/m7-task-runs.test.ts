import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, says } from './m7-channels-fixture';
import { HELD, taskDesktop } from './m7-task-fixture';

const desktop = taskDesktop(() => startFakeProviderServer([...defaultRoutes]));

it('L17 AC 10: an assignment opens one conversation and starts one run in it', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([says('Chart the reef', 'Charted.'), says('Chart the reef', 'Again.')]);
  const task = await d.task('Chart the reef');
  expect(task).toMatchObject({ status: 'planned' });
  await d.assign(task.id, ada);
  const [run, ...more] = d.runsOf(task.id);
  expect(more).toEqual([]);
  expect(run).toMatchObject({
    agent_id: ada,
    trigger: 'task',
    purpose: 'chat',
    initiating_principal: 'local-desktop',
    instruction_source: 'owner',
    unattended: 0,
    permission_mode: 'auto-edit',
  });
  await d.settled();
  expect(
    d.rows('select kind, task_id, origin from conversations where id = ?', run?.conversation_id),
  ).toEqual([{ kind: 'dm', task_id: task.id, origin: 'task' }]);
  expect((await d.get(task.id)).development?.run).toMatchObject({
    agentId: ada,
    state: 'finished',
    summary: 'Charted.',
    href: `/chat/${run?.conversation_id ?? ''}`,
  });
  await d.assign(task.id, null);
  await d.assign(task.id, ada);
  await d.settled();
  expect(d.runsOf(task.id).map((row) => row.conversation_id)).toEqual([
    run?.conversation_id,
    run?.conversation_id,
  ]);
  expect(d.linked(task.id).map((row) => row.outcome)).toEqual(['finished', 'finished']);
});

it('L17 AC 10: the agent keeps its own conversation next to the one of the task', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([says('Chart the reef', 'Charted.')]);
  await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.settled();
  const dm = await d.t.client.conversations.create({
    kind: 'dm',
    agentIds: [ada as `agt_${string}`],
  });
  expect(d.all().map((run) => run.conversation_id)).not.toContain(dm.value.id);
});

it('L17 AC 11: a task in the backlog waits, and the move of the user starts it', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([says('Chart the reef', 'Charted.')]);
  const task = await d.task('Chart the reef', { stateId: 'backlog' });
  await d.assign(task.id, ada);
  expect(d.all()).toEqual([]);
  await d.move(task.id, 'planned');
  expect(d.runsOf(task.id)).toHaveLength(1);
  await d.settled();
  await expect(d.start(task.id)).resolves.toMatch(/^run_/);
  await expect(d.start(task.id)).rejects.toMatchObject({ code: 'tasks.already_running' });
});

it('L17 AC 12: the third task of an agent waits for a free slot', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load(
    ['One', 'Two', 'Three'].map((title) => ({ ...says(title, 'Done.'), delayMs: 60_000 })),
  );
  const tasks: Awaited<ReturnType<typeof d.task>>[] = [];
  for (const title of ['One', 'Two', 'Three'])
    tasks.push(await d.task(title, { assigneeAgentId: ada as `agt_${string}` }));
  const states = () => tasks.map((task) => d.runsOf(task.id)[0]?.status);
  await d.until(() => states().filter((state) => state === 'running').length === 2);
  expect(d.runsOf(tasks[2]?.id ?? '')).toMatchObject([
    { status: 'held', hold_reason: 'agent-busy' },
  ]);
  expect((await d.get(tasks[2]?.id ?? '')).development?.run).toMatchObject({
    state: 'waiting',
    waiting: 'held',
  });
  await d.settled();
  expect(states()).toEqual(['completed', 'completed', 'completed']);
});

it('L17 AC 12: with every slot of the app taken the run waits for that', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  await d.t.client.settings.set({ key: 'runs.globalLimit', value: 1 });
  await d.t.load([{ ...says('One', 'Done.'), delayMs: 60_000 }, says('Two', 'Done.')]);
  const one = await d.task('One', { assigneeAgentId: ada as `agt_${string}` });
  await d.until(() => d.runsOf(one.id)[0]?.status === 'running');
  const two = await d.task('Two', { assigneeAgentId: bob as `agt_${string}` });
  await d.until(() => d.runsOf(two.id)[0]?.status === 'held');
  expect(d.runsOf(two.id)[0]?.hold_reason).toBe('task-limit');
  await d.settled();
  expect(d.runsOf(two.id)[0]?.status).toBe('completed');
});

it('L17 AC 13: another agent takes over with the end of the work before', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  await d.t.load([
    calls('Chart the reef', 'task_list', {}),
    { when: { toolResultFor: 'task_list' }, stream: [{ text: 'North side done.' }], delayMs: HELD },
    says('Chart the reef', 'Bob goes on.'),
  ]);
  const task = await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.until(async () => (await d.t.calls()).length === 2);
  await d.assign(task.id, bob);
  expect(d.runsOf(task.id).map(({ agent_id, status }) => [agent_id, status])).toEqual([
    [ada, 'cancelled'],
    [bob, 'queued'],
  ]);
  expect(d.linked(task.id)).toMatchObject([{ outcome: 'stopped' }, { ended_at: null }]);
  await d.settled();
  const last = (await d.prompts()).at(-1) ?? '';
  expect(last).toContain('Ada worked on this task before you');
  expect(last).toContain('source=\\"handoff\\"');
  expect((await d.get(task.id)).development?.run).toMatchObject({ agentId: bob });
});

it('L17 AC 14: a question moves the task to needs-you, and the answer moves it back', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([
    calls('Chart the reef', 'ask_user', {
      title: 'Which side?',
      fields: [{ id: 'side', kind: 'text', label: 'Side' }],
    }),
    { ...says('nothing', ''), when: { toolResultFor: 'ask_user' }, stream: [{ text: 'North.' }] },
  ]);
  const task = await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.until(async () => (await d.get(task.id)).status === 'needs-you');
  expect(d.rows('select pre_wait_state_id as id from tasks')).toEqual([{ id: 'in-progress' }]);
  const requestId = d.rows<{ id: string }>(
    "select id from agent_inputs where state = 'pending'",
  )[0];
  await d.t.client.toolInputs.answer({ requestId: requestId?.id ?? '', values: { side: 'north' } });
  await d.settled();
  expect(await d.get(task.id)).toMatchObject({ status: 'in-review' });
  const states = d.codes(task.id).filter((code) => !code.startsWith('::run'));
  expect(states).toEqual([
    '::created',
    '::status:in-progress',
    '::status:needs-you',
    '::resumed',
    '::status:in-review',
  ]);
});

it('L17 AC 15: a stopped run shows as stopped and fires no rule', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.client.workflow.setRule({ trigger: 'agent-failed', stateId: 'cancelled' });
  await d.t.load([{ ...says('Chart the reef', 'x'), delayMs: HELD }]);
  const task = await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.running(d.runsOf(task.id)[0]?.id ?? '');
  await d.until(async () => (await d.get(task.id)).status === 'in-progress');
  await d.stop(task.id);
  await d.settled();
  expect(await d.get(task.id)).toMatchObject({
    status: 'in-progress',
    development: { run: { state: 'stopped' } },
  });
  expect(d.linked(task.id)).toMatchObject([{ outcome: 'stopped' }]);
  await expect(d.stop(task.id)).rejects.toMatchObject({ code: 'tasks.not_running' });
  expect(d.codes(task.id).filter((code) => code.startsWith('::run:stopped'))).toHaveLength(1);
});

it('L17 AC 5: each event of a run moves its task once', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const finish = await d.task('Chart the reef');
  const fail = await d.task('Sink the boat');
  await d.t.load([
    calls('Chart the reef', 'ask_user', {
      title: 'Which side?',
      fields: [{ id: 'side', kind: 'text', label: 'Side' }],
    }),
    { when: { toolResultFor: 'ask_user' }, stream: [{ text: 'North.' }] },
    { when: { lastUserIncludes: 'Sink the boat' }, error: { kind: 'context_length' } },
  ]);
  await d.assign(finish.id, ada);
  await d.until(async () => (await d.get(finish.id)).status === 'needs-you');
  const input = d.rows<{ id: string }>("select id from agent_inputs where state = 'pending'")[0];
  await d.t.client.toolInputs.answer({ requestId: input?.id ?? '', values: { side: 'north' } });
  await d.settled();
  await d.assign(fail.id, ada);
  await d.settled();
  const moves = (id: string) =>
    d.rows(
      'select via, dedup_key as key from task_events where task_id = ? and via is not null order by rowid',
      id,
    );
  const [first, second] = [d.runsOf(finish.id)[0]?.id ?? '', d.runsOf(fail.id)[0]?.id ?? ''];
  const wait = d.rows<{ payload: string }>("select payload from events where name = 'run.waiting'");
  const { waitSeq } = JSON.parse(wait[0]?.payload ?? '{}') as { waitSeq: number };
  const all = [
    { via: 'agent-started', key: `run:${first}` },
    { via: 'agent-question', key: `wait:${first}:${waitSeq.toString()}` },
    { via: 'agent-question', key: `resume:${first}:${waitSeq.toString()}` },
    { via: 'agent-finished', key: `run:${first}` },
  ];
  expect(moves(finish.id)).toEqual(all);
  expect(moves(fail.id)).toEqual([
    { via: 'agent-started', key: `run:${second}` },
    { via: 'agent-failed', key: `run:${second}` },
  ]);
  expect(await d.get(fail.id)).toMatchObject({
    status: 'needs-you',
    development: { run: { state: 'failed', summary: '' } },
  });
  d.t.db
    .prepare(
      `insert into events (id, name, at, principal, payload, audit)
       select id || 'x', name, at, principal, payload, audit from events
        where name glob 'run.*' order by seq`,
    )
    .run();
  await d.comment(finish.id, 'Thank you');
  await d.settled();
  expect(moves(finish.id).slice(0, 4)).toEqual(all);
  expect(moves(fail.id)).toHaveLength(2);
});
