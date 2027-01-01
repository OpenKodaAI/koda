import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { after, says } from './m7-channels-fixture';
import { call, done } from './m4-proposal-fixture';
import { HELD, taskDesktop, type TaskDesktop } from './m7-task-fixture';

const desktop = taskDesktop(() => startFakeProviderServer([...defaultRoutes]));
const code = (value: string) => ({ code: value });
const agt = (id: string) => id as `agt_${string}`;
const LEAD = 'Decide which agent';

/** A lead and an agent. Their names are roles in the tests below. */
async function team(d: TaskDesktop) {
  const lead = await d.agent('Lia');
  await d.lead(lead);
  return { lead, ada: await d.agent('Ada') };
}
/** The lead's turn; what it calls stands in the arguments. */
const leadCalls = (...tools: object[]) => ({ when: { lastUserIncludes: LEAD }, ...turn(tools) });
const assignCall = (task: string, agent: string) =>
  call('task_update', { task_id: task, assignee_agent_id: agent });

it('L17 AC 25, L09 AC 60: the lead may only assign the task it was asked about', async () => {
  const d = await desktop();
  const { lead, ada } = await team(d);
  const other = await d.task('Another matter');
  const task = await d.task('Chart the reef');
  await d.t.load([
    leadCalls(
      ...['a', 'b', 'c'].map((title) =>
        call('task_create', { title: `part ${title}`, assignee_agent_id: ada }),
      ),
      assignCall(other.id, ada),
      assignCall(task.id, ada),
    ),
    after('task_update', 'Ada does it.'),
    says('Chart the reef', 'Charted.'),
  ]);
  await d.assign(task.id, 'lead');
  expect(d.origin(task.id).routing_principal).toBe('local-desktop');
  await d.settled();
  const [routing, work, ...more] = d.all();
  expect(more).toEqual([]);
  expect(routing).toMatchObject({ agent_id: lead, purpose: 'routing', status: 'completed' });
  expect(work).toMatchObject({ agent_id: ada, purpose: 'chat', status: 'completed' });
  expect(work?.initiating_principal).toBe('local-desktop');
  expect((await d.get(other.id)).assigneeAgentId).toBeUndefined();
  expect(JSON.stringify((await d.t.calls())[1])).toContain('guardrail.denied');
  expect((await d.get(task.id)).assigneeAgentId).toBe(ada);
  expect(d.origin(task.id).routing_principal).toBeNull();
  expect(d.events('task.routing_failed', task.id)).toEqual([]);
  expect(d.rows("select 1 from tasks where title like 'part %'")).toHaveLength(3);
  expect(d.linked(task.id)).toMatchObject([{ run_id: work?.id, outcome: 'finished' }]);
});

it('L17 AC 22: an agent hands over its own task and no other', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const theirs = await d.task('Count the gulls');
  const mine = await d.task('Chart the reef');
  await d.t.load([
    says('Count the gulls', 'Counted.'),
    {
      when: { lastUserIncludes: 'Chart the reef' },
      ...turn([assignCall(theirs.id, ada), assignCall(mine.id, bob)]),
    },
    after('task_update', 'Done.'),
  ]);
  await d.assign(theirs.id, bob);
  await d.settled();
  const before = await d.get(theirs.id);
  await d.assign(mine.id, ada);
  await d.settled();
  expect(await d.get(theirs.id)).toEqual(before);
  expect(JSON.stringify((await d.t.calls()).at(-1))).toContain('guardrail.denied');
  expect((await d.get(mine.id)).assigneeAgentId).toBe(bob);
  // A hand-over by an agent starts nothing (AC 28).
  expect(d.runsOf(mine.id)).toMatchObject([{ agent_id: ada, status: 'completed' }]);
});

it('L17 AC 31: a lead that names nobody leaves the task open and says so once', async () => {
  const d = await desktop();
  await team(d);
  const task = await d.task('Chart the reef');
  await d.t.load([says(LEAD, 'I do not know.')]);
  await d.assign(task.id, 'lead');
  const [run] = d.all();
  await d.settled();
  const failed = () => d.events('task.routing_failed', task.id);
  await d.until(() => failed().length > 0);
  expect(failed()).toEqual([{ taskId: task.id, runId: run?.id, reason: 'no_assignment' }]);
  expect((await d.get(task.id)).assigneeAgentId).toBeUndefined();
  expect(d.codes(task.id)).toContain('::routing-failed');
  // A stop is a decision of the user, not a failure of the lead.
  await d.t.load([{ ...says(LEAD, 'x'), delayMs: HELD }]);
  await d.assign(task.id, 'lead');
  await d.until(() => d.all()[1]?.status === 'running');
  await d.stop(task.id);
  await d.settled();
  expect(failed()).toHaveLength(1);
});

it('L17 AC 31: a crash before the answer is read ends in one message as well', async () => {
  const d = await desktop();
  await team(d);
  const task = await d.task('Chart the reef');
  await d.t.load([says(LEAD, 'I do not know.')]);
  d.t.db.exec(`create temp trigger crash before insert on main.events
    when new.name = 'task.routing_failed' begin select raise(abort, 'crash'); end;`);
  await d.assign(task.id, 'lead');
  await d.t.waitForRun(d.all()[0]?.id ?? '');
  expect(d.events('task.routing_failed', task.id)).toEqual([]);
  await d.t.restart(true);
  await d.until(() => d.events('task.routing_failed', task.id).length === 1);
  await d.t.restart(true);
  await d.settled();
  expect(d.events('task.routing_failed', task.id)).toHaveLength(1);
});

it('L17 AC 63: another choice of the user stops the lead and starts that agent', async () => {
  const d = await desktop();
  const { lead, ada } = await team(d);
  const task = await d.task('Chart the reef');
  await d.t.load([
    { ...leadCalls(assignCall(task.id, lead)), delayMs: HELD },
    says('Chart the reef', 'Charted.'),
  ]);
  await d.assign(task.id, 'lead');
  await d.until(() => d.all()[0]?.status === 'running');
  await d.assign(task.id, ada);
  expect(d.all().map((run) => [run.purpose, run.status])).toEqual([
    ['routing', 'cancelled'],
    ['chat', 'queued'],
  ]);
  await d.settled();
  expect((await d.get(task.id)).assigneeAgentId).toBe(ada);
  expect(d.events('task.routing_failed', task.id)).toEqual([]);
});

it('L17 AC 63: a comment waits for the end of the agent that handed the task over', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const task = await d.task('Chart the reef');
  await d.t.load([
    { when: { lastUserIncludes: 'Chart the reef' }, ...turn([assignCall(task.id, bob)]) },
    { ...after('task_update', 'Handed over.'), delayMs: 60_000 },
    says('Mind the wreck', 'I will.'),
  ]);
  await d.assign(task.id, ada);
  await d.until(async () => (await d.get(task.id)).assigneeAgentId === bob);
  await d.comment(task.id, 'Mind the wreck');
  expect(d.runsOf(task.id)).toMatchObject([{ agent_id: ada, status: 'running' }]);
  await d.settled();
  await d.until(() => d.runsOf(task.id).length === 2);
  await d.settled();
  expect(d.runsOf(task.id).map((run) => [run.agent_id, run.status])).toEqual([
    [ada, 'completed'],
    [bob, 'completed'],
  ]);
  const last = (await d.prompts()).at(-1) ?? '';
  expect(last).toContain('The user now says:\\nMind the wreck');
  expect(last).toContain('Ada worked on this task before you');
  expect(d.linked(task.id)).toMatchObject([{ outcome: 'finished' }, { outcome: 'finished' }]);
});

it('L17 AC 63: a stop while the run waits for an answer takes the task back', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([
    {
      when: { lastUserIncludes: 'Chart the reef' },
      ...turn([
        call('ask_user', { title: 'Which?', fields: [{ id: 'a', kind: 'text', label: 'A' }] }),
      ]),
    },
  ]);
  const task = await d.task('Chart the reef', { assigneeAgentId: agt(ada) });
  await d.until(async () => (await d.get(task.id)).status === 'needs-you');
  await d.stop(task.id);
  await d.until(async () => (await d.get(task.id)).status !== 'needs-you');
  expect(await d.get(task.id)).toMatchObject({
    status: 'in-progress',
    development: { run: { state: 'stopped' } },
  });
  expect(d.rows('select pre_wait_state_id as id from tasks')).toEqual([{ id: null }]);
});

it('L17 AC 32: an archived agent starts nothing, and the changes of the user stay', async () => {
  const d = await desktop();
  const { ada } = await team(d);
  const bob = await d.agent('Bob');
  const task = await d.task('Chart the reef', { stateId: 'backlog', assigneeAgentId: agt(ada) });
  await d.t.client.agents.archive({ id: agt(ada) });
  await expect(d.start(task.id)).rejects.toMatchObject(code('agent.archived'));
  expect((await d.move(task.id, 'planned')).status).toBe('planned');
  expect((await d.comment(task.id, 'Mind the wreck')).text).toBe('Mind the wreck');
  const other = await d.task('Another matter');
  await expect(d.assign(other.id, ada)).rejects.toMatchObject(code('agent.archived'));
  expect(d.all()).toEqual([]);
  await d.t.load([says(LEAD, 'Nobody.')]);
  await d.assign(other.id, 'lead');
  await d.settled();
  const [prompt] = await d.prompts();
  expect(prompt).toContain(`- ${bob}: Bob`);
  expect(prompt).not.toContain(ada);
});

it('L09 §5.16: under the kill switch a task keeps what a person changes, and nothing starts', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const task = await d.task('Chart the reef', { stateId: 'backlog', assigneeAgentId: agt(ada) });
  const other = await d.task('Another matter');
  await d.t.client.guardrails.engageKillSwitch({});
  await expect(d.start(task.id)).rejects.toMatchObject(code('guardrail.killed'));
  await expect(d.assign(other.id, ada)).rejects.toMatchObject(code('guardrail.killed'));
  expect((await d.move(task.id, 'planned')).status).toBe('planned');
  expect((await d.comment(task.id, 'Mind the wreck')).text).toBe('Mind the wreck');
  expect(d.all()).toEqual([]);
});

it('L17 AC 28: only the user starts a run by moving a task', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const task = await d.task('Chart the reef', { stateId: 'backlog', assigneeAgentId: agt(ada) });
  const { writes } = d.board();
  const [planned, backlog] = [d.state('planned'), d.state('backlog')];
  // The move of a rule and that of a tracker.
  for (const cause of ['rule', 'external'] as const) {
    d.write((tx) => {
      const via = (to: string) => ({
        trigger: 'branch-created' as const,
        dedupKey: `${cause}:${to}`,
        seq: 1,
      });
      writes.edit(tx, task.id, { move: { state: planned, cause, via: via('a') } }, d.system);
      writes.edit(tx, task.id, { move: { state: backlog, cause, via: via('b') } }, d.system);
    });
  }
  const { items } = await d.t.client.tasks.events({ taskId: task.id });
  const undone = items.find((event) => event.undoable);
  await d.t.client.tasks.undoTransition({ eventId: undone?.id as `tev_${string}` });
  expect((await d.get(task.id)).status).toBe('planned');
  expect(d.all()).toEqual([]);
  await d.t.load([says('Chart the reef', 'Charted.')]);
  await d.move(task.id, 'backlog');
  await d.move(task.id, 'planned');
  expect(d.runsOf(task.id)).toHaveLength(1);
  await d.settled();
});

it('L17 AC 29: a comment on a finished task starts work only when the user asks', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const task = await d.task('Chart the reef', { stateId: 'done', assigneeAgentId: agt(ada) });
  await d.comment(task.id, 'Well done');
  expect(d.all()).toEqual([]);
  await d.t.load([says('Mind the wreck', 'I will.')]);
  await d.comment(task.id, 'Mind the wreck', true);
  expect(await d.get(task.id)).toMatchObject({ status: 'planned' });
  expect(d.runsOf(task.id)).toHaveLength(1);
  await d.settled();
  const [prompt] = await d.prompts();
  expect(prompt).toContain('The user now says:\\nMind the wreck');
  expect(prompt).toContain('Well done');
  const nobody = await d.task('Another matter', { stateId: 'done' });
  await expect(d.comment(nobody.id, 'Go', true)).rejects.toMatchObject(code('tasks.no_assignee'));
  expect(await d.get(nobody.id)).toMatchObject({ status: 'done' });
});

it('L17 AC 21: a comment of the user joins the work, one of an agent does not', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  await d.t.load([
    { ...says('Chart the reef', 'Charted.'), delayMs: 60_000 },
    says('Mind the wreck', 'I will.'),
  ]);
  const task = await d.task('Chart the reef', { assigneeAgentId: agt(ada) });
  await d.until(() => d.runsOf(task.id)[0]?.status === 'running');
  await d.comment(task.id, 'Mind the wreck');
  const [first, second] = d.runsOf(task.id);
  expect(second).toMatchObject({ agent_id: ada, conversation_id: first?.conversation_id });
  expect(['queued', 'held']).toContain(second?.status);
  await d.settled();
  await d.until(() => d.linked(task.id).length === 2);
  await d.t.load([
    {
      when: { lastUserIncludes: 'Report now' },
      ...turn([call('task_comment', { task_id: task.id, text: '@Bob look at this' })]),
    },
    done,
  ]);
  const before = d.all().length;
  await d.root(ada, 'Report now');
  await d.settled();
  expect(d.all()).toHaveLength(before + 1);
  expect(d.all().map((run) => run.agent_id)).not.toContain(bob);
  // The name of an agent in a comment of the user brings that agent in.
  await d.t.load([says('@Bob what', 'A reef.'), says('@Bob what', 'Noted.')]);
  await d.comment(task.id, '@Bob what is this?');
  await d.settled();
  const run = d.all().find((row) => row.agent_id === bob);
  expect(run).toMatchObject({ trigger: 'user', status: 'completed' });
  expect(d.linked(task.id).map((row) => row.run_id)).not.toContain(run?.id);
});
