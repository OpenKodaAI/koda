import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TaskStatus, TaskWorkflow } from '@koda/contracts/entities/workflow';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { boardFixture, USER, type BoardFixture } from './testing';

let t: MigratedTestDb;
let b: BoardFixture;
beforeEach(() => {
  t = migratedTestDb();
  b = boardFixture(t);
});
afterEach(() => t.close());

const attempt = async (fn: () => unknown) => fn();
const code = (error: string) => expect.objectContaining({ code: error });
type StateId = TaskWorkflow['states'][number]['id'];

const add = async (name: string, category: TaskStatus = 'planned'): Promise<StateId> => {
  const { value } = await b.workflow.addState({ name, category, hue: 40 }, USER);
  const made = value.states.find((state) => state.name === name.trim().replace(/\s+/g, ' '));
  if (!made) throw new Error('missing');
  return made.id;
};
const ids = async (category: TaskStatus) =>
  (await b.workflow.get({}, USER)).states
    .filter((state) => state.category === category)
    .map((state) => state.id);
const create = async (title: string, more: object = {}) =>
  (await b.tasks.create({ title, ...more }, USER)).value.id;

it('L17 AC 17: removing a state moves its tasks in order and switches its rules off', async () => {
  const [from, to] = [await add('Soon'), await add('Later')];
  const waiting = await create('waits', { stateId: from });
  await b.tasks.update({ id: waiting, patch: { stateId: 'needs-you' } }, USER);
  const there = await create('there', { stateId: to });
  const second = await create('second', { stateId: from });
  const first = await create('first', { stateId: from });
  await b.workflow.setRule({ trigger: 'pr-merged', stateId: from }, USER);
  await b.workflow.setRule({ trigger: 'pr-closed', stateId: to }, USER);
  const { value } = await b.workflow.removeState({ id: from, moveToId: to }, USER);
  expect(value.states.map((state) => state.id)).not.toContain(from);
  expect(value.rules.filter((rule) => rule.trigger.startsWith('pr-'))).toEqual(
    expect.arrayContaining([
      { trigger: 'pr-merged', stateId: null },
      { trigger: 'pr-closed', stateId: to },
    ]),
  );
  const page = await b.tasks.list({ filters: { states: [to] } }, USER);
  expect(page.items.map((task) => task.id)).toEqual([there, first, second]);
  expect(b.row(waiting)).toMatchObject({ state_id: 'needs-you', pre_wait_state_id: to });
  expect(b.history(first).at(-1)).toMatchObject({
    code: `::status:${to}`,
    from_state_id: from,
    actor_kind: 'user',
    via: null,
  });
});

it('L17 AC 17: the last state of a kind, needs-you and a wrong target are refused', async () => {
  const other = await add('Soon');
  const taskId = await create('a');
  const head = t.feed.head();
  const remove = (id: StateId, moveToId: StateId) =>
    attempt(() => b.workflow.removeState({ id, moveToId }, USER));
  await expect(remove('backlog', other)).rejects.toEqual(code('workflow.last_state_of_kind'));
  await expect(remove('needs-you', other)).rejects.toEqual(code('workflow.state_reserved'));
  await expect(remove('planned', 'planned')).rejects.toEqual(code('tasks.invalid_state'));
  await expect(remove('planned', 'done')).rejects.toEqual(code('workflow.cross_category'));
  await expect(remove('wfs_01JF0000000000000000000000', other)).rejects.toEqual(
    code('tasks.invalid_state'),
  );
  expect(b.row(taskId)).toMatchObject({ state_id: 'planned', version: 1 });
  expect(t.feed.head()).toBe(head);
});

it('L17 AC 18: a renamed label changes on every task at once and duplicates merge', async () => {
  const add = (name: string) => b.workflow.addLabel({ name, hue: 40 }, USER);
  await add('Bug');
  const { value } = await add('ui');
  const bug = value.labels.find((label) => label.name === 'bug');
  if (!bug) throw new Error('missing');
  const both = await create('both', { labels: ['bug', 'defect'] });
  const one = await create('one', { labels: ['bug'] });
  const none = await create('none', { labels: ['ui'] });
  const rename = (name: string) =>
    attempt(() => b.workflow.updateLabel({ id: bug.id, name, hue: 40 }, USER));
  await expect(rename('UI')).rejects.toEqual(code('workflow.label_duplicate'));
  expect((await b.tasks.get({ id: one }, USER)).labels).toEqual(['bug']);
  await rename('Defect');
  expect((await b.tasks.get({ id: both }, USER)).labels).toEqual(['defect']);
  expect((await b.tasks.get({ id: one }, USER)).labels).toEqual(['defect']);
  expect([both, one, none].map((id) => b.row(id)['version'])).toEqual([2, 2, 1]);
  expect((await b.tasks.counts({}, USER)).byLabel).toEqual({ defect: 2, ui: 1 });
  const after = await b.workflow.removeLabel({ id: bug.id }, USER);
  expect(after.value.labels.map((label) => label.name)).toEqual(['ui']);
  expect((await b.tasks.get({ id: both }, USER)).labels).toEqual([]);
  await expect(rename('x')).rejects.toEqual(code('rpc.not_found'));
});

it('L17 §5.6: a state name is unique among the names on screen in every language', async () => {
  const soon = await add('  Up   next ');
  for (const name of ['up next', 'PLANNED', 'planejadas', 'Precisa de Você'])
    await expect(
      attempt(() => b.workflow.addState({ name, category: 'planned', hue: 40 }, USER)),
      name,
    ).rejects.toEqual(code('workflow.duplicate_name'));
  await b.workflow.updateState({ id: soon, name: 'UP NEXT' }, USER);
  // Once the built-in state is renamed, its old name is free.
  await b.workflow.updateState({ id: 'planned', name: 'Ready', description: 'x' }, USER);
  await b.workflow.updateState({ id: soon, name: 'Planned' }, USER);
  const { value } = await b.workflow.updateState({ id: 'planned', description: '' }, USER);
  expect(value.states.find((state) => state.id === 'planned')).toEqual({
    id: 'planned',
    name: 'Ready',
    category: 'planned',
    hue: null,
  });
});

it('states are ordered inside their kind and needs-you stays as it is', async () => {
  const [one, two] = [await add('One'), await add('Two')];
  const order = (id: StateId, beforeId: StateId | null) =>
    attempt(() => b.workflow.reorderState({ id, beforeId }, USER));
  await order(two, 'planned');
  expect(await ids('planned')).toEqual([two, 'planned', one]);
  await order(two, null);
  expect(await ids('planned')).toEqual(['planned', one, two]);
  await order(one, one);
  expect(await ids('planned')).toEqual(['planned', one, two]);
  await expect(order(one, 'done')).rejects.toEqual(code('workflow.cross_category'));
  await expect(order('needs-you', null)).rejects.toEqual(code('workflow.state_reserved'));
  await expect(
    attempt(() => b.workflow.addState({ name: 'Ask', category: 'needs-you', hue: 40 }, USER)),
  ).rejects.toEqual(code('workflow.state_reserved'));
});

it('L17 §5.6: at most 20 states of a kind, 50 in all and 200 labels', async () => {
  for (let i = 1; i < 20; i += 1) await add(`p${i.toString()}`);
  await expect(attempt(() => add('p20'))).rejects.toEqual(code('workflow.state_limit'));
  const count = async () => (await b.workflow.get({}, USER)).states.length;
  for (let i = await count(); i < 50; i += 1)
    await add(`x${i.toString()}`, i % 2 === 0 ? 'backlog' : 'done');
  await expect(attempt(() => add('one more', 'in-review'))).rejects.toEqual(
    code('workflow.state_limit'),
  );
  const label = (i: number) =>
    attempt(() => b.workflow.addLabel({ name: `l${i.toString()}`, hue: 40 }, USER));
  const start = (await b.workflow.get({}, USER)).labels.length;
  for (let i = start; i < 200; i += 1) await label(i);
  await expect(label(200)).rejects.toEqual(code('workflow.label_limit'));
});

it('a change of the workflow reaches the topic `workflow`', async () => {
  const head = t.feed.head();
  const { changeSeq } = await b.workflow.setRule({ trigger: 'pr-merged', stateId: null }, USER);
  expect(changeSeq).toBe(head + 1);
  expect(t.feed.read(head)).toMatchObject({ items: [{ topic: 'workflow', entityId: null }] });
});
