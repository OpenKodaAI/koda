import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { syncFixture, TEAM, type SyncFixture, USER } from './testing';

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
const rename = async (title: string, id = task) => {
  await s.tasks.update({ id, patch: { title } }, USER);
};
const connect = async (status: 'connected' | 'expired') => {
  const found = s.accounts.find(({ id }) => id === account);
  if (found) found.status = status;
  s.sync.accountsChanged();
  await s.quiet();
};
const view = async () => (await s.sources.list({}, USER))[0];

it('L17 AC 45: while the account is out nothing moves; after it both sides are read, then sent', async () => {
  await connect('expired');
  expect(await view()).toMatchObject({ state: 'disconnected', pausedReason: 'account' });
  expect(s.sync.interests()).toEqual([]);
  await rename('Mine');
  await s.tasks.update({ id: task, patch: { priority: 'low' } }, USER);
  const before = s.tracker.calls.length;
  await s.after(DAY);
  expect(s.tracker.calls).toHaveLength(before);
  expect(s.states(task)).toEqual([
    ['title', 'pending'],
    ['priority', 'pending'],
  ]);
  const { external } = await s.tasks.get({ id: task }, USER);
  expect(external?.sync).toBe('disconnected');
  s.tracker.edit('i1', { title: 'Theirs', description: 'New there' });
  await s.after(1_000);
  await connect('connected');
  expect(s.tracker.calls.slice(before).map(({ op }) => op)).toEqual([
    'scope',
    'read',
    'read',
    'change',
    'read',
  ]);
  expect(s.row(task)).toMatchObject({
    title: 'Theirs',
    description: 'New there',
    priority: 'low',
  });
  expect(s.states(task)).toEqual([
    ['title', 'conflict'],
    ['priority', 'sent'],
  ]);
  expect(s.tracker.require('i1')).toMatchObject({ title: 'Theirs', priority: 'low' });
  expect(s.stored('task_source.changed').map(({ payload }) => payload['to'])).toEqual([
    'active',
    'disconnected',
    'active',
  ]);
});

it('L17 AC 60: rows of an account that is out for 30 days are dropped and leave no timer', async () => {
  await connect('expired');
  await rename('Mine');
  await s.after(30 * DAY - 2_000);
  expect(s.states(task)).toEqual([['title', 'pending']]);
  await s.after(2_000);
  expect(s.states(task)).toEqual([['title', 'dropped']]);
  expect(s.stored('task.push_resolved').at(-1)?.payload).toMatchObject({
    outcome: 'discarded',
    expired: true,
  });
  expect(s.row(task)['title']).toBe('Mine');
  expect(t.clock.pendingTimers()).toBe(0);
});

it('L17 AC 61: removing the account unlinks its tasks and names what was not sent', async () => {
  s.tracker.add('i2');
  s.tracker.add('i3');
  const more = [await s.import(account, 'ENG-2'), await s.import(account, 'ENG-3')];
  s.flags.stopped = true;
  await rename('Mine');
  await rename('Mine too', more[0]);
  t.db.write((tx) => {
    s.sync.onAccountRemoving(tx, account);
    tx.conn.prepare('delete from integration_accounts where id = ?').run(account);
  });
  s.accounts.length = 0;
  s.flags.stopped = false;
  s.sync.accountsChanged();
  await s.quiet();
  expect(s.removed).toEqual([{ linkId: link, source: 'linear', scopeName: 'Web', unsent: 2 }]);
  for (const id of [task, ...more])
    expect(s.row(id)).toMatchObject({
      source: 'linear',
      external_link_id: null,
      external_account_id: null,
      external_url: expect.stringContaining('linear.app') as string,
    });
  expect(s.stored('task_source.changed').at(-1)?.payload).toMatchObject({
    to: 'disconnected',
    reason: 'account',
  });
  expect(s.job(link)).toBeUndefined();
  expect(s.sync.interests()).toEqual([]);
  expect(t.clock.pendingTimers()).toBe(0);
  const calls = s.tracker.calls.length;
  await s.after(DAY);
  expect(s.tracker.calls).toHaveLength(calls);
});

it('L17 AC 65: one task leaves its issue and keeps its history and address', async () => {
  await s.tasks.comment({ id: task, text: 'Before' }, USER);
  await s.quiet();
  s.flags.stopped = true;
  await rename('Mine');
  const history = s.history(task).length;
  await s.external.unlinkExternal({ id: task }, USER);
  expect(s.row(task)).toMatchObject({
    source: 'koda',
    external_link_id: null,
    external_url: s.tracker.require('i1').url,
  });
  expect(s.history(task).length).toBeGreaterThanOrEqual(history);
  expect(s.states(task)).toEqual([
    ['comment', 'sent'],
    ['title', 'dropped'],
  ]);
  s.flags.stopped = false;
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.changed(account, 'i1');
  expect(s.row(task)['title']).toBe('Mine');
  expect(() => s.external.unlinkExternal({ id: task }, USER)).toThrowError(/not_external/);
  // The issue can come back as another task.
  expect(await s.import(account, 'ENG-1')).not.toBe(task);
});

it('L17 AC 65: removing the link leaves its tasks with their key and no sync', async () => {
  s.flags.stopped = true;
  await rename('Mine');
  await s.sources.remove({ id: link }, USER);
  await s.quiet();
  expect(s.row(task)).toMatchObject({
    source: 'linear',
    external_key: 'ENG-1',
    external_link_id: null,
  });
  expect(t.db.conn.prepare('select count(*) from task_source_links').pluck().get()).toBe(0);
  expect(s.stored('task_source.changed').at(-1)?.payload).toMatchObject({ reason: 'user' });
  expect(s.removed).toEqual([]);
  expect(t.clock.pendingTimers()).toBe(0);
});

it('L17 §4.5: a pause of the user keeps what waits and stops everything else', async () => {
  await s.sources.update({ id: link, patch: { paused: true } }, USER);
  const calls = s.tracker.calls.length;
  await rename('Mine');
  await s.after(DAY);
  expect(s.tracker.calls).toHaveLength(calls);
  expect(await view()).toMatchObject({ state: 'paused', pausedReason: 'user', pendingPushes: 1 });
  expect(t.clock.pendingTimers()).toBe(0);
  await s.sources.update({ id: link, patch: { paused: false } }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Mine');
});

it('L18 AC 74: under the kill switch nothing is sent and nothing waits on a timer', async () => {
  s.flags.stopped = true;
  await rename('Mine');
  await s.after(DAY);
  expect(s.tracker.count('change')).toBe(0);
  expect(t.clock.pendingTimers()).toBe(0);
  s.flags.stopped = false;
  s.sync.switched();
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Mine');
});

it('L18 AC 74: the kill switch between the read and the push keeps the change here', async () => {
  s.tracker.on = (op) => void (op === 'read' && (s.flags.stopped = true));
  await rename('Mine');
  await s.quiet();
  expect(s.tracker.count('change')).toBe(0);
  expect(s.states(task)).toEqual([['title', 'pending']]);
});

it('L17 §5.10.5: only a credential for the API can send, and a refusal changes nothing', async () => {
  const other = s.account({ api: false });
  s.tracker.scopes.set('team-2', { id: 'team-2', name: 'Ops', states: [], users: [] });
  const oneWay = await s.link(other, { scopeId: 'team-2' });
  await expect(
    s.sources.setTwoWay({ id: oneWay, enabled: true, acknowledge: true }, USER),
  ).rejects.toMatchObject({ code: 'tasks.transport_read_only' });
  await expect(
    s.sources.create(
      {
        source: 'linear',
        accountId: account,
        scopeId: TEAM,
        importMode: 'manual',
      },
      USER,
    ),
  ).rejects.toMatchObject({ code: 'tasks.source_exists' });
});

it('L17 §4.6: a credential that stopped working holds the account and counts no attempt', async () => {
  s.tracker.fail('change', new KodaError('integrations.api_credential_invalid'));
  await rename('Mine');
  await s.quiet();
  expect(s.rows(task)).toMatchObject([
    { state: 'pending', attempts: 0, last_error: 'integrations.api_credential_invalid' },
  ]);
  expect(s.job(link)).toMatchObject({ state: 'failing' });
  await s.after(60_000);
  expect(s.states(task)).toEqual([['title', 'sent']]);
});

it('L22 §5.6: "Sync now" runs the jobs it names and keeps the wait of a limit', async () => {
  s.tracker.fail(
    'change',
    new KodaError('rpc.rate_limited', { params: { retryAfterMs: 600_000 } }),
  );
  await rename('Mine');
  await s.quiet();
  expect(s.sync.runNow([`task-sync:${link}`])).toEqual({ started: 0 });
  await s.quiet();
  expect(s.tracker.count('change')).toBe(1);
  await s.after(600_000);
  expect(s.states(task)).toEqual([['title', 'sent']]);
  s.tracker.fail('change', new KodaError('net.unreachable'));
  await rename('Again');
  await s.quiet();
  expect(s.sync.runNow(['task-sync:tsl_other'])).toEqual({ started: 0 });
  expect(s.sync.runNow()).toEqual({ started: 1 });
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Again');
});
