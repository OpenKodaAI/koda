import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { agentWriter, systemWriter, type Writer } from '../board';
import { syncFixture, type SyncFixture, USER } from './testing';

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
const MINUTE = 60_000;
const edit = async (patch: Parameters<typeof s.tasks.update>[0]['patch']) => {
  await s.tasks.update({ id: task, patch }, USER);
};
const write = (id: string, change: Parameters<typeof s.board.writes.edit>[2], by: Writer) =>
  t.db.write((tx) => s.board.writes.edit(tx, id, change, by));
const conflicts = (field: string) =>
  s.history(task).filter(({ code }) => code === `::external:conflict:${field}`);
const names = (prefix: string) => s.stored(prefix).map(({ payload }) => payload['outcome']);

it('L17 AC 40: a move is sent once, read back, and the next poll says nothing', async () => {
  await s.tasks.move({ id: task, stateId: 'in-review', beforeId: null }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').state.id).toBe('st-review');
  expect(s.tracker.calls.map(({ op }) => op).slice(-3)).toEqual(['read', 'change', 'read']);
  expect(s.states(task)).toEqual([['state', 'sent']]);
  const history = s.codes(task);
  await s.changed(account, 'i1');
  expect(s.codes(task)).toEqual(history);
  expect(s.row(task)['state_id']).toBe('in-review');
  expect(s.tracker.count('change')).toBe(1);
});

it('L17 AC 40: every field goes out in the form of the tracker, a state of Koda alone does not', async () => {
  s.tracker.edit('i1', { labels: ['Bug'] });
  await s.changed(account, 'i1');
  await edit({
    priority: 'urgent',
    dueAt: '2026-03-04T10:00:00.000Z',
    description: 'More *text*',
    labels: ['docs', 'mine', 'only-here'],
  });
  await s.tasks.move({ id: task, stateId: 'needs-you', beforeId: null }, USER);
  await s.quiet();
  expect(s.tracker.require('i1')).toMatchObject({
    priority: 'urgent',
    due: '2026-03-04',
    description: 'More *text*',
    labels: ['docs'],
    state: { id: 'st-todo' },
  });
});

it('L17 AC 41: a title changed on both sides keeps theirs, and "Push mine" sends ours', async () => {
  s.tracker.edit('i1', { title: 'Theirs' });
  await edit({ title: 'Mine' });
  await s.quiet();
  expect(s.row(task)['title']).toBe('Theirs');
  expect(s.states(task)).toEqual([['title', 'conflict']]);
  expect(conflicts('title').map(({ text }) => text)).toEqual(['Mine']);
  expect(s.stored('task.sync_conflict')).toHaveLength(1);
  expect(s.tracker.require('i1').title).toBe('Theirs');
  await s.external.resolveConflict({ id: task, field: 'title', keep: 'koda' }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Mine');
  expect(s.row(task)['title']).toBe('Mine');
  expect(s.states(task)).toEqual([['title', 'sent']]);
});

it('L17 AC 42: the later change of a priority wins, and without a time the tracker does', async () => {
  s.flags.stopped = true;
  await edit({ priority: 'low' });
  await s.after(1_000);
  s.priority('i1', 'high', t.clock.now());
  s.flags.stopped = false;
  s.sync.switched();
  await s.quiet();
  expect(s.row(task)['priority']).toBe('high');
  expect(s.states(task)).toEqual([['priority', 'dropped']]);
  expect(conflicts('priority').map(({ text }) => text)).toEqual(['low']);

  s.priority('i1', 'medium', t.clock.now());
  await s.after(1_000);
  await edit({ priority: 'urgent' });
  await s.quiet();
  expect(s.tracker.require('i1').priority).toBe('urgent');
  expect(s.row(task)['priority']).toBe('urgent');

  await s.after(1_000);
  s.tracker.edit('i1', { priority: 'none', times: {} });
  await s.after(1_000);
  await edit({ priority: 'low' });
  await s.quiet();
  expect(s.row(task)['priority']).toBe('none');
  expect(s.tracker.require('i1').priority).toBe('none');
});

it('L17 AC 49: a change there just before a push is right on both sides after one poll', async () => {
  s.tracker.on = (op) => {
    if (op !== 'change') return;
    s.tracker.on = undefined;
    s.priority('i1', 'high', t.clock.now());
  };
  await s.tasks.move({ id: task, stateId: 'in-review', beforeId: null }, USER);
  await s.quiet();
  await s.changed(account, 'i1');
  expect(s.row(task)).toMatchObject({ state_id: 'in-review', priority: 'high' });
  expect(s.tracker.require('i1')).toMatchObject({ priority: 'high', state: { id: 'st-review' } });
  expect(s.states(task)).toEqual([['state', 'sent']]);
});

it('L17 AC 51: a newer title keeps the conflict, which ends after 30 days', async () => {
  s.tracker.edit('i1', { title: 'Theirs' });
  await edit({ title: 'Mine' });
  await s.quiet();
  const since = s.rows(task)[0]?.['conflict_since'];
  await s.after(MINUTE);
  await edit({ title: 'Mine again' });
  await s.quiet();
  expect(s.states(task)).toEqual([
    ['title', 'dropped'],
    ['title', 'conflict'],
  ]);
  expect(s.rows(task)[1]?.['conflict_since']).toBe(since);
  expect(s.tracker.require('i1').title).toBe('Theirs');
  t.clock.sleep(30 * 24 * 60 * MINUTE);
  await s.quiet();
  expect(s.states(task).at(-1)).toEqual(['title', 'dropped']);
  expect(s.stored('task.push_resolved').at(-1)?.payload).toMatchObject({
    outcome: 'discarded',
    expired: true,
  });
});

it('L17 AC 51: labels of both sides are merged and sent', async () => {
  s.tracker.edit('i1', { labels: ['Bug', 'Old'] });
  await s.changed(account, 'i1');
  await s.after(1_000);
  s.tracker.edit('i1', { labels: ['Old', 'New'] });
  await edit({ labels: ['bug', 'docs'] });
  await s.quiet();
  expect([...s.tracker.require('i1').labels].sort()).toEqual(['New', 'docs']);
  expect((await s.tasks.get({ id: task }, USER)).labels.sort()).toEqual(['docs', 'new']);
  expect(s.states(task)).toEqual([['labels', 'sent']]);
});

it('L17 AC 56: an answer lost after the change was made ends sent, without a conflict', async () => {
  for (const [change, op] of [
    [{ title: 'Mine' }, 'change'],
    [{ priority: 'high' as const }, 'change'],
  ] as const) {
    s.tracker.fail(op, new KodaError('net.timeout'), 'after');
    await edit(change);
    await s.quiet();
    expect(s.states(task).at(-1)?.[1]).toBe('pending');
    await s.after(MINUTE);
  }
  await s.tasks.move({ id: task, stateId: 'done', beforeId: null }, USER);
  await s.quiet();
  expect(s.states(task)).toEqual([
    ['title', 'sent'],
    ['priority', 'sent'],
    ['state', 'sent'],
  ]);
  expect(s.tracker.count('change')).toBe(3);
  expect(s.stored('task.sync_conflict')).toEqual([]);
  expect(s.codes(task).filter((code) => String(code).includes('conflict'))).toEqual([]);
});

it('L17 AC 50: a comment whose answer was lost is found again after a restart', async () => {
  s.tracker.fail('comment', new KodaError('net.timeout'), 'after');
  await s.tasks.comment({ id: task, text: 'Looks good' }, USER);
  await s.quiet();
  expect(s.states(task)).toEqual([['comment', 'pending']]);
  await s.crash();
  expect(s.states(task)).toEqual([['comment', 'sent']]);
  expect(s.tracker.count('comment')).toBe(1);
  const talk = () => s.history(task).filter(({ code }) => code === '::comment');
  expect(talk()).toMatchObject([
    { push_state: 'sent', external_id: s.tracker.require('i1').comments[0]?.id },
  ]);
  await s.changed(account, 'i1', 'webhook');
  expect(talk()).toHaveLength(1);
});

it('L17 AC 50: the event of a comment can come before its answer', async () => {
  s.tracker.fail('comment', new KodaError('net.timeout'), 'after');
  await s.tasks.comment({ id: task, text: 'Looks good' }, USER);
  await s.quiet();
  await s.changed(account, 'i1', 'webhook');
  expect(s.states(task)).toEqual([['comment', 'sent']]);
  await s.after(MINUTE);
  expect(s.tracker.count('comment')).toBe(1);
  expect(s.history(task).filter(({ code }) => code === '::comment')).toHaveLength(1);
});

it('L17 AC 57: a refused comment waits for the user, who sends or drops it', async () => {
  s.tracker.fail('comment', new KodaError('integrations.scope_missing'), 'before', 2);
  await s.tasks.comment({ id: task, text: 'First' }, USER);
  await s.quiet();
  expect(s.rows(task)).toMatchObject([
    { state: 'awaiting-user', last_error: 'integrations.scope_missing' },
  ]);
  expect(s.stored('task.push_pending').map(({ payload }) => payload['reason'])).toEqual([
    'send_failed',
  ]);
  await s.external.resolvePush({ id: task, action: 'push' }, USER);
  await s.quiet();
  expect(s.states(task)).toEqual([['comment', 'awaiting-user']]);
  await s.external.resolvePush({ id: task, action: 'push' }, USER);
  await s.quiet();
  expect(s.states(task)).toEqual([['comment', 'sent']]);
  s.tracker.fail('comment', new KodaError('integrations.scope_missing'));
  await s.tasks.comment({ id: task, text: 'Second' }, USER);
  await s.quiet();
  await s.external.resolvePush({ id: task, action: 'discard' }, USER);
  await s.quiet();
  expect(s.states(task)[1]).toEqual(['comment', 'dropped']);
  expect(s.tracker.require('i1').comments.map(({ text }) => text)).toEqual(['First']);
  expect(s.stored('task.sync_conflict')).toEqual([]);
});

it('L17 AC 60: a write while the first is on its way waits and goes after it', async () => {
  let second: Promise<void> | undefined;
  s.tracker.on = (op) => {
    if (op !== 'change' || second) return;
    second = edit({ title: 'Second' });
  };
  await edit({ title: 'First' });
  await s.quiet();
  await second;
  await s.quiet();
  expect(s.states(task)).toEqual([
    ['title', 'sent'],
    ['title', 'sent'],
  ]);
  expect(s.tracker.calls.filter(({ op }) => op === 'change').map(({ detail }) => detail)).toEqual([
    { issue: 'i1', field: 'title', value: 'First' },
    { issue: 'i1', field: 'title', value: 'Second' },
  ]);
  expect(s.row(task)['title']).toBe('Second');
  expect(s.stored('task.sync_conflict')).toEqual([]);
});

it('L17 AC 60: a push that failed waits longer each time and gives up after ten', async () => {
  s.tracker.fail(
    'change',
    new KodaError('net.unreachable', { detail: 'status 503' }),
    'before',
    99,
  );
  await edit({ title: 'Mine' });
  await s.quiet();
  expect(s.rows(task)).toMatchObject([{ state: 'pending', attempts: 1 }]);
  await s.after(MINUTE - 1);
  expect(s.tracker.count('change')).toBe(1);
  await s.after(1);
  expect(s.tracker.count('change')).toBe(2);
  await s.after(MINUTE);
  expect(s.tracker.count('change')).toBe(2);
  for (let n = 0; n < 9; n += 1) await s.after(60 * MINUTE);
  expect(s.tracker.count('change')).toBe(10);
  expect(s.rows(task)).toMatchObject([{ state: 'conflict', last_error: 'net.unreachable' }]);
});

it('L17 AC 60: a new text there keeps the conflict; "Keep theirs" ends the hold with it', async () => {
  const agent = s.agent('Nova');
  const run = s.runOn(agent, task, { tainted: true, taintSources: ['web'] });
  write(task, { title: 'Injected' }, agentWriter(run));
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.changed(account, 'i1');
  expect(s.states(task)).toEqual([['title', 'conflict']]);
  expect(s.sync.conflictHeld({ id: task, field: 'title' })).toEqual({ held: true });
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs, newer' });
  await s.changed(account, 'i1');
  expect(s.states(task)).toEqual([['title', 'conflict']]);
  expect(s.row(task)['title']).toBe('Theirs, newer');
  await s.external.resolveConflict({ id: task, field: 'title', keep: 'upstream' }, USER);
  expect(s.holds(task)).toEqual([]);
  expect(s.sync.conflictHeld({ id: task, field: 'title' })).toEqual({ held: false });
  await edit({ title: 'Clean' });
  expect(s.states(task).at(-1)).toEqual(['title', 'pending']);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Clean');
});

it('L17 AC 62: a full outbox takes no row, says so, and sends the field after it drained', async () => {
  const insert = t.db.conn.prepare(
    `insert into task_sync_outbox (id, task_id, link_id, field, value, value_hash, author, koda_at,
       state, created_at)
     select ?, ?, ?, 'comment', json_object('to', 'x'), 'h', 'user', 0, 'awaiting-user', ?`,
  );
  t.db.write(() => {
    for (let n = 0; n < 1_000; n += 1) insert.run(t.ids.next('tso'), task, link, t.clock.now());
  });
  await edit({ title: 'Mine' });
  await s.quiet();
  expect(s.rows(task)).toHaveLength(1_000);
  expect(s.row(task)['title']).toBe('Mine');
  const facet = (id: string) => s.sync.facets.of([id], true).get(id)?.external?.sync;
  expect(facet(task)).toBe('held');
  expect(s.job(link)).toMatchObject({ state: 'failing', last_error: 'tasks.outbox_full' });
  t.db.write((tx) => tx.conn.prepare("update task_sync_outbox set state = 'dropped'").run());
  expect(facet(task)).toBe('pending');
  s.sync.runNow([`task-sync:${link}`]);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Mine');
  expect(facet(task)).toBe('synced');
  expect(s.job(link)).toMatchObject({ state: 'idle', last_error: null });
});

it('L17 AC 67: a row for an issue outside of its team is refused before any request', async () => {
  t.db.write((tx) =>
    tx.conn
      .prepare("update tasks set external_hashes = json_set(external_hashes, '$.scope', 'other')")
      .run(),
  );
  const before = s.tracker.calls.length;
  await edit({ title: 'Mine' });
  await s.quiet();
  expect(s.tracker.calls).toHaveLength(before);
  expect(s.rows(task)).toMatchObject([{ state: 'conflict', last_error: 'tasks.issue_moved' }]);
});

it('L17 AC 67: an issue that moved to another team since is read and not written', async () => {
  s.tracker.edit('i1', { scopeId: 'team-2' });
  await edit({ title: 'Mine' });
  await s.quiet();
  expect(s.rows(task)).toMatchObject([{ state: 'conflict', last_error: 'tasks.issue_moved' }]);
  expect(s.tracker.count('change')).toBe(0);
});

it('L17 AC 69: the job runs while it sends, rests after, fails with its reason and goes with the link', async () => {
  const seen: unknown[] = [];
  const told: string[] = [];
  s.publisher.domainBus.on('sync_job.changed', ({ id }) => void told.push(id));
  s.tracker.on = (op) => void (op === 'change' && seen.push(s.job(link)?.['state']));
  expect(s.job(link)).toMatchObject({ state: 'idle' });
  await edit({ title: 'Mine' });
  await s.quiet();
  expect(seen).toEqual(['running']);
  expect(s.job(link)).toMatchObject({ state: 'idle', last_success_at: t.clock.now() });
  expect(told).toEqual([`task-sync:${link}`, `task-sync:${link}`]);
  s.tracker.fail('change', new KodaError('net.unreachable'));
  await edit({ title: 'Again' });
  await s.quiet();
  expect(s.job(link)).toMatchObject({
    state: 'failing',
    last_error: 'net.unreachable',
    network_error: 1,
    next_due_at: t.clock.now() + MINUTE,
  });
  await s.sources.remove({ id: link }, USER);
  expect(s.job(link)).toBeUndefined();
  expect(told).toHaveLength(5);
});

it('L17 §5.10.4: a change that the system made from the tracker is not sent back', async () => {
  write(task, { title: 'By a rule' }, systemWriter());
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('By a rule');
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.changed(account, 'i1');
  expect(s.states(task)).toEqual([['title', 'sent']]);
  expect(names('task.push_resolved')).toEqual([]);
});
