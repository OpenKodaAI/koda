import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { seededRandom } from '../../kernel';
import type { TaskChanged } from './index';
import { boardFixture, USER, type BoardFixture } from './testing';

let t: MigratedTestDb;
let b: BoardFixture;
beforeEach(() => {
  t = migratedTestDb();
  b = boardFixture(t);
});
afterEach(() => t.close());

const create = async (title: string, more: object = {}) =>
  (await b.tasks.create({ title, ...more }, USER)).value;
const code = (error: string) => expect.objectContaining({ code: error });
/** Runs a command whose refusal may be thrown at once or come as a rejection. */
const attempt = async (fn: () => unknown) => fn();
const order = async (stateId: 'planned' | 'done' | 'in-progress') =>
  (await b.tasks.list({ filters: { states: [stateId] }, limit: 500 }, USER)).items.map(
    (task) => task.id,
  );

it('L17 AC 1: concurrent creates get consecutive keys and different ranks', async () => {
  const made = await Promise.all(['a', 'b', 'c'].map((title) => create(title)));
  expect(made.map((task) => task.key)).toEqual(['KODA-1', 'KODA-2', 'KODA-3']);
  expect(new Set(made.map((task) => b.row(task.id)['rank'])).size).toBe(3);
  await expect(attempt(() => create('d', { stateId: 'wfs_01JF0000000000000000000000' })))
    .rejects //
    .toEqual(code('tasks.invalid_state'));
  // A refused create leaves no gap, and a key does not come back when its row is gone.
  t.db.write((tx) => tx.conn.prepare('delete from tasks where key_n = 3').run());
  expect((await create('e')).key).toBe('KODA-4');
});

it('L17 §6: a lost key counter starts after the newest task', async () => {
  await create('a');
  t.db.write((tx) => tx.conn.prepare('delete from task_key_counter').run());
  expect((await create('b')).key).toBe('KODA-2');
});

it('L17 AC 2: a new state writes its kind in the same row write', async () => {
  const task = await create('a');
  // A trigger sees each row write: both columns have to change in one.
  t.db.conn.exec(`create temp table writes (state_id text, status text);
    create temp trigger watch after update on main.tasks
    begin insert into writes values (new.state_id, new.status); end`);
  const { value } = await b.tasks.update(
    { id: task.id, patch: { stateId: 'in-review', title: 'b' } },
    USER,
  );
  expect(value).toMatchObject({ stateId: 'in-review', status: 'in-review', version: 2 });
  expect(t.db.conn.prepare('select * from writes').all()).toEqual([
    { state_id: 'in-review', status: 'in-review' },
  ]);
});

it('L17 AC 3: an edit of an older version is refused and changes nothing', async () => {
  const task = await create('a');
  await b.tasks.update({ id: task.id, expectedVersion: 1, patch: { title: 'b' } }, USER);
  const head = t.feed.head();
  const before = b.row(task.id);
  await expect(
    attempt(() => b.tasks.update({ id: task.id, expectedVersion: 1, patch: { title: 'c' } }, USER)),
  ).rejects.toEqual(code('db.conflict'));
  expect(b.row(task.id)).toEqual(before);
  expect(t.feed.head()).toBe(head);
});

it('L17 AC 4: a move lands right before its neighbour and 1,000 moves share no rank', async () => {
  const ids: string[] = [];
  for (const title of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    ids.unshift((await create(title)).id);
  expect(await order('planned')).toEqual(ids);
  const random = seededRandom(3);
  const pick = (count: number) => Math.floor(random() * count);
  const model = { planned: ids, 'in-progress': [] as string[], done: [] as string[] };
  const states = ['planned', 'in-progress', 'done'] as const;
  for (let i = 0; i < 1_000; i += 1) {
    const taskId = [...states.flatMap((state) => model[state])].sort()[pick(8)] as `tsk_${string}`;
    const stateId = states[pick(3)] ?? 'planned';
    for (const state of states) model[state] = model[state].filter((id) => id !== taskId);
    const at = pick(model[stateId].length + 1);
    const beforeId = (model[stateId][at] ?? null) as `tsk_${string}` | null;
    model[stateId].splice(at, 0, taskId);
    await b.tasks.move({ id: taskId, stateId, beforeId }, USER);
    if (i % 50 === 0) for (const state of states) expect(await order(state)).toEqual(model[state]);
  }
  for (const state of states) expect(await order(state)).toEqual(model[state]);
  const equal = t.db.conn
    .prepare('select 1 from tasks group by state_id, rank having count(*) > 1')
    .all();
  expect(equal).toEqual([]);
});

it('a state without room is spread out in the same write and keeps its order', async () => {
  const [last, first] = [await create('last'), await create('first')];
  let near = first;
  // Always between the first task and the one put in before it: the gap halves each time.
  for (let i = 0; i < 300; i += 1) {
    const task = await create('x', { stateId: 'backlog' });
    await b.tasks.move({ id: task.id, stateId: 'planned', beforeId: near.id }, USER);
    await b.tasks.move({ id: near.id, stateId: 'planned', beforeId: task.id }, USER);
    near = task;
  }
  const ranks = t.db.conn.prepare('select rank from tasks').pluck().all() as string[];
  expect(Math.max(...ranks.map((rank) => rank.length))).toBeLessThanOrEqual(32);
  expect((await order('planned')).at(-1)).toBe(last.id);
});

it('a drop on the same place writes nothing and an order change keeps the version', async () => {
  const [low, high] = [await create('low'), await create('high')];
  const head = t.feed.head();
  await b.tasks.move({ id: high.id, stateId: 'planned', beforeId: low.id }, USER);
  expect(t.feed.head()).toBe(head);
  await b.tasks.move({ id: high.id, stateId: 'planned', beforeId: null }, USER);
  expect(await order('planned')).toEqual([low.id, high.id]);
  expect(b.row(high.id)).toMatchObject({ version: 1 });
  expect(b.history(high.id).map((event) => event['code'])).toEqual(['::created']);
  expect(b.stored().map((event) => event.name)).toEqual(['task.created', 'task.created']);
});

it('L17 §5.2: a new task goes to the first state of its kind, a closed kind to planned', async () => {
  expect(await create('a')).toMatchObject({ stateId: 'planned', priority: 'none', source: 'koda' });
  expect((await create('b', { status: 'backlog' })).stateId).toBe('backlog');
  expect((await create('c', { status: 'done' })).stateId).toBe('planned');
  const closed = await create('d', { stateId: 'done' });
  expect(b.row(closed.id)['closed_at']).toBe(t.clock.now());
});

it('writes history, events and one feed row that name the task and no words of it', async () => {
  const agentId = b.agent('Nova');
  const task = await create('Secret plan', { labels: ['Big Bug'] });
  const head = t.feed.head();
  const { value, changeSeq } = await b.tasks.update(
    {
      id: task.id,
      patch: {
        title: 'Hidden title',
        description: 'Hidden text',
        priority: 'high',
        labels: ['Big Bug', 'ui'],
        dueAt: '2027-01-02T00:00:00.000Z',
        assigneeAgentId: agentId,
        stateId: 'in-progress',
      },
    },
    USER,
  );
  expect(value.labels).toEqual(['big-bug', 'ui']);
  expect(value.events.map((event) => event.code).sort()).toEqual([
    `::assigned:${agentId}`,
    '::created',
    '::due:2027-01-02T00:00:00.000Z',
    '::labels:+ui',
    '::priority:high',
    '::status:in-progress',
    '::title',
  ]);
  const read = t.feed.read(head);
  expect(read).toMatchObject({ items: [{ topic: 'tasks', entityId: task.id, op: 'upsert' }] });
  expect(changeSeq).toBe(head + 1);
  const stored = b.stored();
  expect(stored.map((event) => event.name)).toEqual([
    'task.created',
    'task.updated',
    'task.status_changed',
    'task.assigned',
  ]);
  expect(stored.at(-1)?.payload).toEqual({
    taskId: task.id,
    agentId,
    startsRun: false,
    actor: { kind: 'user' },
  });
  expect(JSON.stringify(stored)).not.toMatch(/Hidden|Secret/);
});

it('L17 §4.3: assigning checks the agent, and asking the lead or a start needs the run module', async () => {
  const archived = b.agent('Old', true);
  const nova = b.agent('Nova');
  const task = await create('a');
  const assign = (assigneeAgentId: `agt_${string}` | 'lead') =>
    attempt(() => b.tasks.update({ id: task.id, patch: { assigneeAgentId } }, USER));
  await expect(assign(archived)).rejects.toEqual(code('agent.archived'));
  await expect(assign('agt_01JF0000000000000000000000')).rejects.toEqual(
    code('tasks.agent_not_found'),
  );
  await expect(assign('lead')).rejects.toEqual(code('agent.no_lead'));
  b.setLead(nova);
  await expect(assign('lead')).rejects.toEqual(code('rpc.not_found'));
  await expect(attempt(() => create('b', { start: true }))).rejects.toEqual(
    code('tasks.no_assignee'),
  );
  await expect(attempt(() => create('b', { start: true, assigneeAgentId: nova }))).rejects.toEqual(
    code('rpc.not_found'),
  );
  expect(b.row(task.id)).toMatchObject({ version: 1, assignee_agent_id: null });
  expect(await b.tasks.counts({}, USER)).toMatchObject({ open: 1 });
});

it('L17 §3.1 counts the open tasks of each agent', async () => {
  const [nova, atlas, idle] = [b.agent('Nova'), b.agent('Atlas'), b.agent('Idle')];
  for (const title of ['one', 'two']) await create(title, { assigneeAgentId: nova });
  await create('three', { assigneeAgentId: atlas });
  await create('nobody');
  for (const stateId of ['done', 'cancelled'] as const) {
    const { id } = await create(stateId, { assigneeAgentId: idle });
    await b.tasks.move({ id, stateId, beforeId: null }, USER);
  }
  expect(await b.tasks.counts({}, USER)).toMatchObject({
    open: 4,
    openByAgent: { [nova]: 2, [atlas]: 1 },
  });
  expect((await b.tasks.counts({}, USER)).openByAgent).not.toHaveProperty(idle);
});

it('hands each change to the run module once, inside its transaction', async () => {
  const nova = b.agent('Nova');
  b.setLead(nova);
  const seen: TaskChanged[] = [];
  b.board.attachRuns({
    changed(change, tx) {
      expect(tx.conn.inTransaction).toBe(true);
      seen.push(change);
      return change.start;
    },
    commented: () => undefined,
    linkAccepted: () => undefined,
  });
  const task = await create('a', { assigneeAgentId: nova, start: true });
  expect(task).toMatchObject({ stateId: 'in-progress' });
  expect(b.stored().at(-1)?.payload).toMatchObject({ startsRun: true });
  await b.tasks.update(
    { id: task.id, patch: { assigneeAgentId: 'lead', stateId: 'planned' } },
    USER,
  );
  expect(seen).toHaveLength(2);
  expect(seen[1]).toMatchObject({
    task: { id: task.id, stateId: 'planned', assigneeAgentId: null },
    by: { actor: { kind: 'user' } },
    assignment: { from: nova, to: null, lead: true },
    move: { from: 'in-progress', to: 'planned', cause: 'move' },
  });
});

it('a failing run module takes the change back with it', async () => {
  b.board.attachRuns({
    changed: () => {
      throw new Error('no run');
    },
    commented: () => undefined,
    linkAccepted: () => undefined,
  });
  const task = await create('a');
  await expect(
    attempt(() => b.tasks.update({ id: task.id, patch: { stateId: 'done' } }, USER)),
  ).rejects.toThrow('no run');
  expect(b.row(task.id)).toMatchObject({ state_id: 'planned', version: 1 });
  expect(b.history(task.id)).toHaveLength(1);
});

it('L17 §5.4: needs-you keeps where the task was until it leaves', async () => {
  const task = await create('a', { stateId: 'in-progress' });
  const to = (stateId: 'needs-you' | 'in-review') =>
    b.tasks.update({ id: task.id, patch: { stateId } }, USER);
  await to('needs-you');
  expect(b.row(task.id)).toMatchObject({ pre_wait_state_id: 'in-progress', waiting_reason: null });
  await to('in-review');
  expect(b.row(task.id)).toMatchObject({ pre_wait_state_id: null, waiting_reason: null });
});

it('a caller that is neither a person nor the Core is refused', async () => {
  await expect(
    attempt(() => b.tasks.create({ title: 'x' }, { ...USER, principal: 'webhook:x' })),
  ).rejects.toEqual(code('guardrail.denied'));
});
