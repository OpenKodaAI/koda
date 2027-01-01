import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { syncFixture, type SyncFixture, USER } from './testing';

/** What the user wrote here and what the tracker says (L17 §4.6, §5.10.4, §5.10.6). */

let t: MigratedTestDb;
let s: SyncFixture;
let account: `acc_${string}`;
let link: `tsl_${string}`;
let task: `tsk_${string}`;
beforeEach(async () => {
  t = migratedTestDb();
  s = syncFixture(t);
  account = s.account();
  s.tracker.add('i1');
  link = await s.link(account, { twoWay: true });
  task = await s.import(account, 'ENG-1');
  await s.after(1_000);
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});
const DAY = 86_400_000;
const connect = async (status: 'connected' | 'expired') => {
  const found = s.accounts.find(({ id }) => id === account);
  if (found) found.status = status;
  s.sync.accountsChanged();
  await s.quiet();
};

it('keeps a text whose push expired in the history when the tracker has another one', async () => {
  await connect('expired');
  await s.tasks.update({ id: task, patch: { description: 'My careful notes' } }, USER);
  await s.after(30 * DAY - 2_000);
  await s.after(2_000);
  expect(s.states(task)).toEqual([['description', 'dropped']]);
  expect(s.row(task)['description']).toBe('My careful notes');
  s.tracker.edit('i1', { description: 'Theirs' });
  await connect('connected');
  expect(s.row(task)['description']).toBe('Theirs');
  // §5.10.4 step 2: both changed and no row, so §5.10.6 decides: Koda's text is kept in history.
  expect(s.codes(task)).toContain('::external:conflict:description');
  expect(JSON.stringify(s.history(task))).toContain('My careful notes');
});

it('opens a task again when its issue is readable again as it was', async () => {
  const issue = s.tracker.require('i1');
  s.tracker.issues.delete('i1');
  s.sync.runNow();
  await connect('expired');
  await connect('connected');
  expect(s.row(task)['status']).toBe('cancelled');
  // It is back as it was: nobody changed it there, so its time is the old one.
  s.tracker.issues.set('i1', issue);
  await s.after(60_000);
  await s.changed(account, 'i1');
  await connect('expired');
  await connect('connected');
  expect(s.row(task)['status']).not.toBe('cancelled');
});

it('puts the text of the tracker in place of a newer one when the user keeps theirs', async () => {
  await s.sources.update({ id: link, patch: { paused: true } }, USER);
  await s.tasks.update({ id: task, patch: { title: 'Mine' } }, USER);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.sources.update({ id: link, patch: { paused: false } }, USER);
  await s.quiet();
  expect(s.states(task)).toEqual([['title', 'conflict']]);
  expect(s.row(task)['title']).toBe('Theirs');
  await s.tasks.update({ id: task, patch: { title: 'Mine again' } }, USER);
  await s.quiet();
  expect(s.states(task).at(-1)).toEqual(['title', 'conflict']);
  await s.external.resolveConflict({ id: task, field: 'title', keep: 'upstream' }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Theirs');
  // §4.6: keep upstream, and the upstream value stays in Koda.
  expect(s.row(task)['title']).toBe('Theirs');
});

it('does not assign an issue to the user after the task was unassigned', async () => {
  await s.sources.update({ id: link, patch: { assignUpstream: true } }, USER);
  const agent = s.agent('Nova');
  await s.sources.update({ id: link, patch: { paused: true } }, USER);
  await s.tasks.update({ id: task, patch: { assigneeAgentId: agent } }, USER);
  await s.quiet();
  expect(s.states(task)).toEqual([['assignee', 'pending']]);
  await s.tasks.update({ id: task, patch: { assigneeAgentId: null } }, USER);
  await s.quiet();
  await s.sources.update({ id: link, patch: { paused: false } }, USER);
  await s.quiet();
  expect(s.row(task)['assignee_agent_id']).toBeNull();
  expect(s.tracker.require('i1').assignee).toBeNull();
});

it('assigns an issue to who the account is after its credential changed', async () => {
  await s.sources.update({ id: link, patch: { assignUpstream: true } }, USER);
  const agent = s.agent('Nova');
  // The credential of the account is replaced by the one of another person of the same workspace.
  s.tracker.me = { id: 'u-bot', name: 'Bot' };
  const found = s.accounts.find(({ id }) => id === account);
  if (found) found.credential = 'second';
  s.sync.accountsChanged();
  await s.quiet();
  await s.tasks.update({ id: task, patch: { assigneeAgentId: agent } }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').assignee?.id).toBe('u-bot');
});
