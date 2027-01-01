import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { ToolCtx } from '../../tools';
import { agentWriter, requireState, type Writer } from '../board';
import { heldPushes } from './index';
import { syncFixture, type SyncFixture, USER } from './testing';

let t: MigratedTestDb;
let s: SyncFixture;
let account: `acc_${string}`;
let link: `tsl_${string}`;
let task: `tsk_${string}`;
let other: `tsk_${string}`;
let agent: `agt_${string}`;
beforeEach(async () => {
  t = migratedTestDb();
  s = syncFixture(t);
  account = s.account();
  s.tracker.add('i1');
  s.tracker.add('i2');
  link = await s.link(account, { twoWay: true });
  task = await s.import(account, 'ENG-1');
  other = await s.import(account, 'ENG-2');
  agent = s.agent('Nova');
  await s.after(1_000);
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});
const MONTH = 30 * 86_400_000;
type Change = Parameters<typeof s.board.writes.edit>[2];
const by = (tainted = true): Writer =>
  agentWriter(
    s.runOn(agent, task, { tainted, ...(tainted ? { taintSources: ['web:news'] } : {}) }),
  );
const write = async (id: string, change: Change, writer = by()) => {
  t.db.write((tx) => s.board.writes.edit(tx, id, change, writer));
  await s.quiet();
};
const say = async (text: string, { run }: Writer) => {
  await s.board.tools.task_comment?.execute(
    { task_id: task, text },
    // The board reads only the run of a call.
    { runId: run?.runId } as unknown as ToolCtx,
  );
  await s.quiet();
};
const moved = (id: 'in-review'): Change => ({
  move: { state: requireState(t.db, id), cause: 'move' },
});
const outcomes = () => s.stored('task.push_resolved').map(({ payload }) => payload['outcome']);
const held = () => heldPushes(t.db);
const detail = async () => (await s.tasks.get({ id: task }, USER)).pushes;

it('L17 AC 43: text of a tainted run waits, also after a user corrected it; its choices do not', async () => {
  await write(task, { description: 'Injected' });
  expect(s.row(task)['description']).toBe('Injected');
  expect(s.states(task)).toEqual([['description', 'awaiting-user']]);
  expect(s.holds(task)).toEqual([{ field: 'description', reason: 'held_text' }]);
  expect(held().forTask(task)).toMatchObject({ linkId: link, count: 1 });
  expect(s.tracker.count('change')).toBe(0);
  await s.tasks.update(
    { id: task, patch: { description: 'Injected, fixed' } },
    { principal: 'device:dev_1', clientId: 'phone' },
  );
  await s.quiet();
  expect(s.states(task)).toEqual([
    ['description', 'dropped'],
    ['description', 'awaiting-user'],
  ]);
  expect(outcomes()).toEqual(['replaced']);
  expect(held().list()).toHaveLength(1);

  await write(task, { ...moved('in-review'), priority: 'high' });
  expect(s.tracker.require('i1')).toMatchObject({
    description: 'As reported',
    priority: 'high',
    state: { id: 'st-review' },
  });
  await write(other, moved('in-review'));
  expect(s.rows(other)).toMatchObject([
    { field: 'state', state: 'awaiting-user', hold_reason: 'other_issue' },
  ]);
  expect(s.tracker.require('i2').state.id).toBe('st-todo');

  await s.external.resolvePush({ id: task, action: 'push' }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').description).toBe('Injected, fixed');
  expect(s.holds(task)).toEqual([]);
  expect(held().forTask(task)).toBeUndefined();
});

it('L17 AC 43: a title from the tracker that replaces held text ends the hold', async () => {
  await s.sources.setTwoWay({ id: link, enabled: false }, USER);
  await s.sources.setTwoWay({ id: link, enabled: true, acknowledge: true }, USER);
  await write(task, { title: 'Injected' });
  await s.sources.setTwoWay({ id: link, enabled: false }, USER);
  expect(s.holds(task)).toHaveLength(1);
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.changed(account, 'i1');
  expect(s.row(task)['title']).toBe('Theirs');
  expect(s.holds(task)).toEqual([]);
});

it('L17 AC 43, 68: "send without asking" lifts only the hold of text', async () => {
  await expect(
    Promise.resolve(s.sources.setTwoWay({ id: link, enabled: true, pushAgentText: true }, USER)),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  await s.sources.setTwoWay(
    { id: link, enabled: true, pushAgentText: true, acknowledge: true },
    USER,
  );
  await write(task, { description: 'From a page' });
  expect(s.tracker.require('i1').description).toBe('From a page');
  await write(other, moved('in-review'));
  await say('Done', by());
  expect(s.rows(other)).toMatchObject([{ state: 'awaiting-user', hold_reason: 'other_issue' }]);
  expect(s.rows(task).at(-1)).toMatchObject({
    field: 'comment',
    state: 'awaiting-user',
    hold_reason: 'agent_comment',
  });
  expect(s.tracker.count('comment')).toBe(0);
});

it('L17 AC 44: a comment of an agent waits, or goes with its name and does not come back', async () => {
  await say('Fixed it', by(false));
  expect(s.history(task).at(-1)).toMatchObject({ code: '::comment', push_state: 'awaiting-user' });
  expect(await detail()).toMatchObject([
    { field: 'comment', reason: 'agent_comment', state: 'awaiting-user' },
  ]);
  await s.external.resolvePush({ id: task, action: 'discard' }, USER);
  expect(s.history(task).at(-1)).toMatchObject({ push_state: 'discarded' });
  await s.sources.setTwoWay({ id: link, enabled: true, pushAgentComments: true }, USER);
  await say('And tested', by(false));
  expect(s.tracker.require('i1').comments.map(({ text }) => text)).toEqual(['[Nova] And tested']);
  await s.changed(account, 'i1');
  expect(s.history(task).filter(({ code }) => code === '::comment')).toHaveLength(2);
});

it('L17 AC 55, 59, L25 AC 33: a held text that changed there is a conflict with its hold', async () => {
  await write(task, { description: 'Injected' });
  s.tracker.edit('i1', { description: 'Theirs' });
  await s.changed(account, 'i1');
  expect(s.states(task)).toEqual([['description', 'conflict']]);
  expect(s.holds(task)).toHaveLength(1);
  expect(s.row(task)['description']).toBe('Theirs');
  expect(
    s.history(task).filter(({ code }) => code === '::external:conflict:description'),
  ).toMatchObject([{ text: 'Injected' }]);
  expect(outcomes()).toEqual(['replaced']);
  expect(held().forTask(task)).toBeUndefined();
  expect(s.sync.conflictHeld({ id: task, field: 'description' })).toEqual({ held: true });
  await s.external.resolveConflict({ id: task, field: 'description', keep: 'koda' }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').description).toBe('Injected');
  expect(s.holds(task)).toEqual([]);
});

it('L17 AC 55, 59: a held state goes with a later change there and stays over an earlier one', async () => {
  await write(other, moved('in-review'));
  await s.after(1_000);
  s.tracker.move('i2', 'st-done');
  await s.changed(account, 'i2');
  expect(s.states(other)).toEqual([['state', 'dropped']]);
  expect(s.row(other)['state_id']).toBe('done');
  expect(s.holds(other)).toEqual([]);
  expect(outcomes()).toEqual(['replaced']);

  const early = t.clock.now();
  await s.after(1_000);
  await write(other, moved('in-review'));
  s.tracker.move('i2', 'st-doing', early + 1);
  await s.changed(account, 'i2');
  expect(s.states(other).at(-1)).toEqual(['state', 'awaiting-user']);
  expect(s.row(other)['state_id']).toBe('in-review');
  await s.external.resolvePush({ id: other, action: 'push' }, USER);
  await s.quiet();
  expect(s.tracker.require('i2').state.id).toBe('st-review');
  expect(outcomes()).toEqual(['replaced', 'pushed']);
});

it('L17 AC 59: turning two-way off drops what waits and says so', async () => {
  await write(task, { description: 'Injected' });
  await say('Hello', by(false));
  await s.sources.setTwoWay({ id: link, enabled: false }, USER);
  expect(s.states(task)).toEqual([
    ['description', 'dropped'],
    ['comment', 'dropped'],
  ]);
  expect(outcomes()).toEqual(['discarded', 'discarded']);
  expect(s.job(link)).toBeUndefined();
  await s.quiet();
  expect(t.clock.pendingTimers()).toBe(0);
});

it('L17 AC 62: "Edit and send" changes the title here in the same step', async () => {
  await write(task, { title: 'Injected' });
  const [push] = (await detail()) ?? [];
  await s.external.resolvePush(
    {
      id: task,
      outboxIds: push ? [push.id] : [],
      action: 'push',
      edited: { field: 'title', value: 'Reviewed' },
    },
    USER,
  );
  expect(s.row(task)['title']).toBe('Reviewed');
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Reviewed');
  expect(s.states(task)).toEqual([['title', 'sent']]);
  const history = s.history(task).length;
  await s.changed(account, 'i1');
  expect(s.history(task)).toHaveLength(history);
  expect(s.row(task)['title']).toBe('Reviewed');
});

it('L17 AC 62: an edited comment is sent and shown as edited', async () => {
  await say('Raw', by(false));
  await s.external.resolvePush(
    { id: task, action: 'push', edited: { field: 'comment', value: 'Polished' } },
    USER,
  );
  await s.quiet();
  expect(s.tracker.require('i1').comments.map(({ text }) => text)).toEqual(['[Nova] Polished']);
  expect(s.history(task).at(-1)).toMatchObject({ text: 'Polished', push_state: 'sent' });
});

it('L17 AC 43: a push of another task, or one that is over, is not found', async () => {
  await write(task, { title: 'Injected' });
  const [push] = (await detail()) ?? [];
  const send = (id: `tsk_${string}`) =>
    s.external.resolvePush({ id, outboxIds: push ? [push.id] : [], action: 'push' }, USER);
  expect(() => send(other)).toThrowError(/push_not_found/);
  await send(task);
  expect(() => send(task)).toThrowError(/push_not_found/);
});

it('L17 AC 66: a held value nobody answers for 30 days is dropped and stays held here', async () => {
  await write(task, { description: 'Injected' });
  await s.after(MONTH - 1_000);
  expect(s.states(task)).toEqual([['description', 'awaiting-user']]);
  await s.after(1_000);
  expect(s.states(task)).toEqual([['description', 'dropped']]);
  expect(s.stored('task.push_resolved').at(-1)?.payload).toMatchObject({
    outcome: 'discarded',
    expired: true,
  });
  expect(s.row(task)['description']).toBe('Injected');
  expect(s.holds(task)).toHaveLength(1);
  expect(t.clock.pendingTimers()).toBe(0);
});
