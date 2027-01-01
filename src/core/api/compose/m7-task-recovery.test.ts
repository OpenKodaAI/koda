import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { after, says } from './m7-channels-fixture';
import { call } from './m4-proposal-fixture';
import { HELD, taskDesktop, type TaskDesktop } from './m7-task-fixture';

const desktop = taskDesktop(() => startFakeProviderServer([...defaultRoutes]));
const agt = (id: string) => id as `agt_${string}`;

/** The Core dies between the commit of a start and its dispatch. Each start survives it once. */
const starts: Record<string, (d: TaskDesktop, id: string, ada: string) => Promise<unknown>> = {
  'an assignment': (d, id, ada) => d.assign(id, ada),
  'a move': async (d, id) => d.move(id, 'planned'),
  'a start': (d, id) => d.start(id),
  'a comment': (d, id) => d.comment(id, 'Mind the wreck'),
  'a reopening': (d, id) => d.comment(id, 'Mind the wreck', true),
};

it.each(Object.keys(starts))(
  'L17 AC 23: a crash after %s neither loses nor repeats it',
  async (how) => {
    const d = await desktop();
    const ada = await d.agent('Ada');
    const task = await d.task('Chart the reef', {
      stateId: how === 'a reopening' ? 'done' : how === 'an assignment' ? 'planned' : 'backlog',
      ...(how === 'an assignment' ? {} : { assigneeAgentId: agt(ada) }),
    });
    await d.t.load([says('Chart the reef', 'Charted.')]);
    await starts[how]?.(d, task.id, ada);
    const [run] = d.runsOf(task.id);
    expect(run?.status).toBe('queued');
    await d.t.restart(true);
    await d.t.load([says('Chart the reef', 'Charted.')]);
    await d.settled();
    await d.until(() => d.linked(task.id)[0]?.outcome);
    expect(d.runsOf(task.id)).toMatchObject([{ id: run?.id, status: 'completed' }]);
    expect(d.linked(task.id)).toMatchObject([{ run_id: run?.id, outcome: 'finished' }]);
    await d.t.restart(true);
    await d.settled();
    expect(d.runsOf(task.id)).toHaveLength(1);
    expect(d.codes(task.id).filter((code) => code.startsWith('::run:finished'))).toHaveLength(1);
  },
);

it('L17 AC 13, AC 63: a takeover that died half way goes on with one run', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  await d.t.load([{ ...says('Chart the reef', 'x'), delayMs: HELD }]);
  const task = await d.task('Chart the reef', { assigneeAgentId: agt(ada) });
  await d.until(() => d.runsOf(task.id)[0]?.status === 'running');
  await d.assign(task.id, bob);
  await d.t.restart(true);
  await d.t.load([says('Chart the reef', 'Charted.')]);
  await d.settled();
  await d.until(() => d.linked(task.id)[1]?.outcome);
  expect(d.runsOf(task.id).map((run) => [run.agent_id, run.status])).toEqual([
    [ada, 'cancelled'],
    [bob, 'completed'],
  ]);
  expect(d.linked(task.id)).toMatchObject([{ outcome: 'stopped' }, { outcome: 'finished' }]);
});

it('L17 AC 63: a crash before the waiting comment is read starts the next agent once', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const task = await d.task('Chart the reef');
  await d.t.load([
    {
      when: { lastUserIncludes: 'Chart the reef' },
      ...turn([call('task_update', { task_id: task.id, assignee_agent_id: bob })]),
    },
    { ...after('task_update', 'Handed over.'), delayMs: 60_000 },
  ]);
  await d.assign(task.id, ada);
  await d.until(async () => (await d.get(task.id)).assigneeAgentId === bob);
  await d.comment(task.id, 'Mind the wreck');
  // The step that follows the end fails, and its position goes back to before the end. This is what
  // a Core leaves that died between the two.
  const position = () =>
    d.t.db.prepare("select last_seq from event_cursors where consumer = 'task-runs'").pluck().get();
  const before = position();
  d.t.db.exec(`create temp trigger crash before update on main.task_runs
    begin select raise(abort, 'crash'); end;`);
  d.t.clock.advance(60_000);
  await d.t.waitForRun(d.runsOf(task.id)[0]?.id ?? '');
  expect(d.runsOf(task.id)).toHaveLength(1);
  d.t.db.prepare("update event_cursors set last_seq = ? where consumer = 'task-runs'").run(before);
  await d.t.restart(true);
  await d.t.load([says('Mind the wreck', 'I will.')]);
  await d.until(() => d.runsOf(task.id).length === 2);
  await d.settled();
  await d.t.restart(true);
  await d.settled();
  expect(d.runsOf(task.id).map((run) => [run.agent_id, run.status])).toEqual([
    [ada, 'completed'],
    [bob, 'completed'],
  ]);
});

it('L17 AC 14: a crash between the question and the answer keeps the way back', async () => {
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
  await d.t.restart(true);
  await d.until(() => d.runsOf(task.id)[0]?.status !== 'running');
  const [run] = d.runsOf(task.id);
  expect(await d.get(task.id)).toMatchObject({ status: 'needs-you' });
  expect(run?.status).toBe('interrupted');
  await d.stop(task.id);
  await d.until(async () => (await d.get(task.id)).status === 'in-progress');
  await d.until(() => d.linked(task.id)[0]?.outcome === 'stopped');
});
