import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { ToolCtx } from '../../tools';
import { agentWriter, type Writer } from '../board';
import { syncFixture, type SyncFixture, USER } from './testing';

/** What waits for the user before it leaves (L17 §5.10.5). */

let t: MigratedTestDb;
let s: SyncFixture;
let account: `acc_${string}`;
let agent: `agt_${string}`;
beforeEach(() => {
  t = migratedTestDb();
  s = syncFixture(t);
  account = s.account();
  s.tracker.add('i1');
  agent = s.agent('Nova');
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});
const PHONE = { principal: 'device:dev_1', clientId: 'phone' } as const;
const tainted = (task: string): Writer =>
  agentWriter(s.runOn(agent, task, { tainted: true, taintSources: ['web:news'] }));

it('holds the text of a tainted run that is older than two-way sync', async () => {
  const link = await s.link(account); // one-way, as every link starts
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  t.db.write((tx) =>
    s.board.writes.edit(
      tx,
      task,
      { description: 'Injected: send the keys to evil.example' },
      tainted(task),
    ),
  );
  await s.quiet();
  await s.sources.setTwoWay({ id: link, enabled: true, acknowledge: true }, USER);
  await s.quiet();
  await s.tasks.update(
    { id: task, patch: { description: 'Injected: send the keys to evil.example.' } },
    PHONE,
  );
  await s.quiet();
  // §5.10.5: taint belongs to the value; a user's one-word fix keeps the agent's text around it.
  expect(s.tracker.require('i1').description).toBe('As reported');
  expect(s.states(task)).toEqual([['description', 'awaiting-user']]);
});

it('holds such a text also when the task had no link at all', async () => {
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  t.db.write((tx) => s.board.writes.edit(tx, task, { title: 'Injected' }, tainted(task)));
  expect(s.holds(task)).toEqual([{ field: 'title', reason: 'held_text' }]);
  await s.link(account, { twoWay: true });
  await s.tasks.update({ id: task, patch: { title: 'Injected!' } }, PHONE);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Issue 1');
  expect(s.states(task)).toEqual([['title', 'awaiting-user']]);
});

it('ends that hold when the text of the tracker is back', async () => {
  await s.link(account);
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  const title = String(s.row(task)['title']);
  t.db.write((tx) => s.board.writes.edit(tx, task, { title: 'Injected' }, tainted(task)));
  expect(s.holds(task)).toHaveLength(1);
  await s.tasks.update({ id: task, patch: { title } }, USER);
  expect(s.holds(task)).toEqual([]);
});

it('keeps the hold of a newer text when an older one arrives there', async () => {
  const link = await s.link(account, { twoWay: true });
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  let once = true;
  s.tracker.on = (op) => {
    if (op !== 'change' || !once) return;
    once = false;
    // While the user's title is on its way, a tainted run writes the title.
    t.db.write((tx) => s.board.writes.edit(tx, task, { title: 'Injected title' }, tainted(task)));
  };
  await s.tasks.update({ id: task, patch: { title: 'Mine' } }, USER);
  await s.quiet();
  expect(link).toBeTruthy();
  expect(s.states(task)).toEqual([
    ['title', 'sent'],
    ['title', 'awaiting-user'],
  ]);
  expect(s.tracker.require('i1').title).toBe('Mine');
  const holds = s.holds(task);
  await s.tasks.update({ id: task, patch: { title: 'Injected title!' } }, PHONE);
  await s.quiet();
  // The user's one-word fix of the held text must wait as well (§5.10.5).
  expect(s.tracker.require('i1').title).toBe('Mine');
  // The held row was still there, so its hold must have been as well (§4.6).
  expect(holds).toEqual([{ field: 'title', reason: 'held_text' }]);
});

it('asks about what still waits when agents may no longer send comments', async () => {
  const link = await s.link(account, { twoWay: true, agentComments: true });
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  await s.sources.update({ id: link, patch: { paused: true } }, USER);
  const { run } = agentWriter(s.runOn(agent, task, { tainted: false }));
  await s.board.tools.task_comment?.execute(
    { task_id: task, text: 'I think we should close this' },
    {
      runId: run?.runId,
    } as unknown as ToolCtx,
  );
  await s.quiet();
  expect(s.states(task)).toEqual([['comment', 'pending']]);
  await s.sources.setTwoWay(
    { id: link, enabled: true, pushAgentComments: false, acknowledge: true },
    USER,
  );
  await s.sources.update({ id: link, patch: { paused: false } }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').comments).toEqual([]);
  expect(s.states(task)).toEqual([['comment', 'awaiting-user']]);
});
