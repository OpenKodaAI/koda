import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { after, calls } from './m7-channels-fixture';
import { routineDesktop, type RoutineDesk } from './m7-routine-fixture';

/** What automations start through what their runs change (L18 §5.12). */

const desktop = routineDesktop(() => startFakeProviderServer([...defaultRoutes]));

type State = Parameters<RoutineDesk['state']>[0];

/** An automation that moves the task of its event on, when it reaches `from`. */
async function mover(d: RoutineDesk, agentId: string, taskId: string, from: State, to: State) {
  const name = `From ${from}`;
  const { value } = await d.t.client.automations.create({
    name,
    agentId: agentId as `agt_${string}`,
    prompt: name,
    trigger: {
      kind: 'event',
      source: 'koda',
      event: 'task.status_changed',
      filter: `status:${from}`,
    },
    destination: { kind: 'none', label: '' },
  });
  return {
    id: value.id,
    turns: [
      calls(name, 'task_update', { task_id: taskId, state_id: d.state(to).id }),
      after('task_update', 'Moved.'),
    ],
  };
}
const seen = (d: RoutineDesk, id: string) =>
  d.occurrences(id).map((row) => [row.status, row.skip_reason, row.chain_depth]);

it('L18 AC 21: an automation that changes a task is not started by its own change', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const task = await d.task('North leg');
  // Every change of any task starts it, also the one that it makes.
  const { value } = await d.t.client.automations.create({
    name: 'Tidy',
    agentId: ada as `agt_${string}`,
    prompt: 'Tidy the board',
    trigger: { kind: 'event', source: 'koda', event: 'task.status_changed' },
    destination: { kind: 'none', label: '' },
  });
  await d.t.load([
    calls('Tidy the board', 'task_update', { task_id: task.id, state_id: d.state('done').id }),
    after('task_update', 'Moved.'),
  ]);
  await d.move(task.id, d.state('in-progress').id);
  await d.through(() => d.occurrences(value.id).length === 2);
  await d.settled();
  expect(seen(d, value.id)).toEqual([
    ['success', null, 0],
    ['skipped', 'loop', 0],
  ]);
});

it('L18 AC 21: three automations that start each other stop at the third', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const { id } = await d.task('North leg');
  const ring = [
    await mover(d, ada, id, 'in-progress', 'in-review'),
    await mover(d, ada, id, 'in-review', 'done'),
    await mover(d, ada, id, 'done', 'in-progress'),
  ];
  // The model does the same in every round, so only the limit ends it.
  await d.t.load(ring.flatMap(({ turns }) => [...turns, ...turns]));
  await d.move(id, d.state('in-progress').id);
  await d.through(() => d.occurrences(ring[0]?.id ?? '').length === 2);
  await d.settled();
  expect(ring.map((step) => seen(d, step.id))).toEqual([
    [
      ['success', null, 0],
      ['skipped', 'loop', 0],
    ],
    [['success', null, 1]],
    [['success', null, 2]],
  ]);
  // A person starts a new chain.
  await d.t.load(ring.flatMap(({ turns }) => turns));
  await d.move(id, d.state('in-review').id);
  await d.through(() => d.occurrences(ring[1]?.id ?? '').length > 1);
  expect(seen(d, ring[1]?.id ?? '')[1]?.[2]).toBe(0);
});

it('L18 AC 21: the chain goes through a task, an automation and a worker', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const { value } = await d.t.client.automations.create({
    name: 'Follow up',
    agentId: ada as `agt_${string}`,
    prompt: 'Follow the new task',
    trigger: { kind: 'event', source: 'koda', event: 'task.created' },
    destination: { kind: 'none', label: '' },
  });
  const team = await d.channel([ada, bob]);
  const write = (title: string) => ({ title, assignee_agent_id: ada });
  await d.t.load([
    // A worker of a channel makes the task,
    calls('Plan the survey', 'delegate', { agent_id: bob, instruction: 'Write the first leg' }),
    calls('Write the first leg', 'task_create', write('First leg')),
    // the automation it starts makes the next one,
    calls('Follow the new task', 'task_create', write('Second leg')),
    after('task_create', 'Written.'),
    after('delegate', 'Planned.'),
    // and the run of that task makes a third.
    calls('Second leg', 'task_create', write('Third leg')),
    after('task_create', 'Written.'),
  ]);
  await d.send(team, 'Plan the survey');
  await d.through(() => d.occurrences(value.id).length === 2);
  await d.settled();
  const [first, own] = d.occurrences(value.id);
  expect(first).toMatchObject({ status: 'success', chain_depth: 1 });
  // Its own task starts nothing, whatever the depth.
  expect(own).toMatchObject({ status: 'skipped', skip_reason: 'loop' });
  const named = (title: string) =>
    d.rows<{ id: string }>('select id from tasks where title = ?', title)[0]?.id ?? '';
  expect(d.origin(named('Second leg')).chain_depth).toBe(2);
  const run = await d.start(named('Second leg'));
  await d.ended(run);
  expect(d.run(run).chain_depth).toBe(2);
  expect(named('Third leg')).toBe('');
});
