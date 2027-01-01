import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { syncFixture, TEAM, type SyncFixture, USER } from './testing';

let t: MigratedTestDb;
let s: SyncFixture;
let account: `acc_${string}`;
beforeEach(() => {
  t = migratedTestDb();
  s = syncFixture(t);
  account = s.account();
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});
const HOUR = 3_600_000;

it('L17 AC 35: an issue becomes a task with its fields, its newest comments and a careful origin', async () => {
  const comments = Array.from({ length: 25 }, (_, n) => ({
    id: `c${n.toString()}`,
    author: 'Ann',
    text: `note ${n.toString()}`,
    at: t.clock.now() + n,
  }));
  s.tracker.add('i12', {
    title: 'Broken link',
    priority: 'high',
    labels: ['Bug'],
    state: { id: 'st-doing', name: 'In Progress', type: 'started' },
    due: '2026-02-03',
    comments,
  });
  const id = await s.import(account, 'ENG-12');
  expect(s.row(id)).toMatchObject({
    title: 'Broken link',
    source: 'linear',
    external_key: 'ENG-12',
    state_id: 'in-progress',
    priority: 'high',
    due_at: Date.UTC(2026, 1, 3),
    origin_source: 'owner',
    origin_tainted: 1,
    origin_mode_cap: 'auto-edit',
    chain_depth: 0,
    assignee_agent_id: null,
  });
  const { events, labels } = await s.tasks.get({ id }, USER);
  expect(labels).toEqual(['bug']);
  const talk = events.filter(({ code }) => code === '::comment');
  expect(talk.map(({ text }) => text)).toEqual(
    comments
      .slice(5)
      .map(({ text }) => text)
      .reverse(),
  );
  expect(talk.every(({ actor }) => actor.kind === 'external')).toBe(true);
  await expect(s.import(account, 'https://linear.app/acme/issue/ENG-12')).rejects.toMatchObject({
    code: 'tasks.already_imported',
    messageRef: { params: { taskId: id } },
  });
  expect(t.db.conn.prepare('select count(*) from tasks').pluck().get()).toBe(1);
});

it('L17 AC 35: an address of another workspace, a missing issue and a wrong link import nothing', async () => {
  s.tracker.add('i12');
  const other = await s.link(account, { scopeId: TEAM });
  s.tracker.add('i13', { scopeId: 'team-2' });
  await expect(s.import(account, 'https://linear.app/other/issue/ENG-12')).rejects.toMatchObject({
    code: 'tasks.external_not_found',
  });
  await expect(s.import(account, 'ENG-99')).rejects.toMatchObject({
    code: 'tasks.external_not_found',
  });
  await expect(
    s.external.importExternal(
      { source: 'linear', accountId: account, ref: 'ENG-13', linkId: other },
      USER,
    ),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  expect(t.db.conn.prepare('select count(*) from tasks').pluck().get()).toBe(0);
});

it('L17 AC 30: the labels of the tracker follow it, a label of Koda stays', async () => {
  s.tracker.add('i1', { labels: ['Bug', 'Old'] });
  const id = await s.import(account, 'ENG-1');
  await s.tasks.update({ id, patch: { labels: ['bug', 'old', 'mine'] } }, USER);
  await s.after(1_000);
  s.tracker.edit('i1', { labels: ['Bug', 'New'] });
  await s.changed(account, 'i1');
  const { labels } = await s.tasks.get({ id }, USER);
  expect([...labels].sort()).toEqual(['bug', 'mine', 'new']);
});

it('L17 AC 37: a new issue is imported once by poll and webhook, an older one never', async () => {
  s.tracker.add('i1');
  await s.after(1_000);
  await s.link(account, { importMode: 'auto' });
  await s.after(1_000);
  s.tracker.add('i2');
  await s.changed(account, 'i2', 'poll');
  await s.changed(account, 'i2', 'webhook');
  await s.changed(account, 'i1');
  const keys = t.db.conn.prepare('select external_key from tasks').pluck().all();
  expect(keys).toEqual(['ENG-2']);
});

it('L17 AC 37: a filter, a manual link and a paused one keep new issues out', async () => {
  const id = await s.link(account, { importMode: 'auto', filter: 'web' });
  await s.after(1_000);
  s.tracker.add('i1');
  await s.changed(account, 'i1');
  await s.sources.update({ id, patch: { filter: '', importMode: 'manual' } }, USER);
  s.tracker.add('i2');
  await s.changed(account, 'i2');
  await s.sources.update({ id, patch: { importMode: 'auto', paused: true } }, USER);
  s.tracker.add('i3');
  await s.changed(account, 'i3');
  expect(t.db.conn.prepare('select count(*) from tasks').pluck().get()).toBe(0);
});

it('L17 AC 38, L25 AC 30: the default agent gets an imported issue from the system, and no run', async () => {
  const agent = s.agent('Nova');
  await s.link(account, { importMode: 'auto', defaultAssigneeAgentId: agent });
  await s.after(1_000);
  s.tracker.add('i2');
  await s.changed(account, 'i2');
  const task = t.db.conn.prepare('select * from tasks').get() as Record<string, unknown>;
  expect(task).toMatchObject({ assignee_agent_id: agent });
  const [assigned, ...more] = s.stored('task.assigned');
  expect(more).toEqual([]);
  expect(assigned?.payload).toMatchObject({ startsRun: false, actor: { kind: 'system' } });
});

it('L17 AC 39: without two-way the tracker wins over an edit here and nothing is sent', async () => {
  s.tracker.add('i1');
  await s.link(account);
  const id = await s.import(account, 'ENG-1');
  await s.after(1_000);
  await s.tasks.update({ id, patch: { title: 'Mine' } }, USER);
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.changed(account, 'i1');
  expect(s.row(id)['title']).toBe('Theirs');
  expect(s.rows(id)).toEqual([]);
  expect(s.tracker.count('change')).toBe(0);
});

it('L17 AC 46: a deleted issue cancels its open task and leaves a done one', async () => {
  s.tracker.add('i1');
  s.tracker.add('i2', { state: { id: 'st-done', name: 'Done', type: 'completed' } });
  await s.link(account);
  const [open, done] = [await s.import(account, 'ENG-1'), await s.import(account, 'ENG-2')];
  await s.after(1_000);
  s.tracker.edit('i1', { gone: true });
  s.tracker.edit('i2', { gone: true });
  await s.changed(account, 'i1');
  await s.changed(account, 'i2');
  expect(s.row(open)['state_id']).toBe('cancelled');
  expect(s.codes(open)).toContain('::external:deleted');
  expect(s.row(done)['state_id']).toBe('done');
});

it('L17 §5.10.4: a move there moves the task once and starts nothing', async () => {
  s.tracker.add('i1');
  await s.link(account);
  const id = await s.import(account, 'ENG-1');
  await s.after(1_000);
  s.tracker.move('i1', 'st-done');
  s.tracker.say('i1', { id: 'c1', text: '@Nova please look' });
  await s.changed(account, 'i1');
  await s.changed(account, 'i1', 'webhook');
  expect(s.row(id)['state_id']).toBe('done');
  expect(s.codes(id).filter((code) => code === '::external:closed')).toHaveLength(1);
  expect(s.codes(id).filter((code) => code === '::comment')).toHaveLength(1);
  await s.after(1_000);
  s.tracker.move('i1', 'st-doing');
  await s.changed(account, 'i1');
  expect(s.codes(id)).toContain('::external:reopened');
});

it('L17 AC 64: a team that is gone pauses the link until the user resumes it', async () => {
  s.tracker.add('i1');
  const link = await s.link(account, { twoWay: true });
  const id = await s.import(account, 'ENG-1');
  const scope = s.tracker.scopes.get(TEAM);
  s.tracker.scopes.clear();
  s.tracker.issues.clear();
  await s.tasks.update({ id, patch: { title: 'Mine' } }, USER);
  await s.quiet();
  const [view] = await s.sources.list({}, USER);
  expect(view).toMatchObject({ state: 'paused', pausedReason: 'scope_missing', pendingPushes: 1 });
  expect(s.sync.interests()).toEqual([]);
  expect(s.row(id)['state_id']).toBe('planned');
  const before = s.tracker.calls.length;
  await s.after(3 * HOUR);
  expect(s.tracker.calls).toHaveLength(before);
  if (scope) s.tracker.scopes.set(TEAM, scope);
  s.tracker.add('i1', { title: 'Issue 1' });
  await s.sources.update({ id: link, patch: { paused: false } }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Mine');
  expect(s.states(id)).toEqual([['title', 'sent']]);
});

it('L17 AC 64: twenty answers nobody can read in an hour pause the link', async () => {
  s.tracker.add('i1');
  const link = await s.link(account);
  await s.import(account, 'ENG-1');
  s.tracker.fail('read', new KodaError('tasks.external_unparseable'), 'before', 40);
  for (let n = 0; n < 19; n += 1) {
    await s.after(1_000);
    s.tracker.edit('i1', { title: `t${n.toString()}` });
    await s.changed(account, 'i1');
  }
  const state = async () =>
    (await s.sources.list({}, USER)).map((view) => [view.state, view.pausedReason]);
  expect(await state()).toEqual([['active', undefined]]);
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'last' });
  await s.changed(account, 'i1');
  expect(await state()).toEqual([['paused', 'schema']]);
  s.tracker.heal();
  await s.sources.update({ id: link, patch: { paused: false } }, USER);
  await s.quiet();
  expect(t.db.conn.prepare('select title from tasks').pluck().get()).toBe('last');
});
