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
  account = s.account({ api: false });
  s.tracker.add('i1');
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});
const PASS = 15 * 60_000;
const count = () => t.db.conn.prepare('select count(*) from tasks').pluck().get();

it('L17 AC 47: without a credential for the API issues come over MCP and nothing is sent', async () => {
  const preview = await s.sources.preview(
    { source: 'linear', accountId: account, scopeId: TEAM },
    USER,
  );
  expect(preview).toMatchObject({ transport: 'mcp', needs: 'api-credential' });
  await expect(s.link(account, { importMode: 'auto' })).rejects.toMatchObject({
    code: 'integrations.api_credential_required',
  });
  const link = await s.link(account);
  await expect(
    s.sources.setTwoWay({ id: link, enabled: true, acknowledge: true }, USER),
  ).rejects.toMatchObject({ code: 'tasks.transport_read_only' });
  s.tracker.fail('read', new KodaError('tasks.external_unparseable'));
  await expect(s.import(account, 'ENG-1')).rejects.toMatchObject({
    code: 'tasks.external_unparseable',
  });
  expect(count()).toBe(0);
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.after(PASS);
  expect(s.row(task)['title']).toBe('Theirs');
  expect(s.job(link)).toMatchObject({ state: 'idle', next_due_at: expect.any(Number) as number });
  expect(s.sync.interests()).toEqual([]);
});

it('L17 AC 47: a new credential lets the link send, and its own passes end', async () => {
  const link = await s.link(account);
  const task = await s.import(account, 'ENG-1');
  const found = s.accounts.find(({ id }) => id === account);
  if (found) found.api = true;
  s.sync.accountsChanged();
  await s.quiet();
  expect((await s.sources.list({}, USER))[0]).toMatchObject({ transport: 'api' });
  expect(s.job(link)).toBeUndefined();
  expect(t.clock.pendingTimers()).toBe(0);
  await s.sources.setTwoWay({ id: link, enabled: true, acknowledge: true }, USER);
  await s.tasks.update({ id: task, patch: { title: 'Mine' } }, USER);
  await s.quiet();
  expect(s.tracker.require('i1').title).toBe('Mine');
});

it('L17 §5.10.8: a single issue without a link is read again as well', async () => {
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Theirs' });
  await s.after(PASS);
  expect(s.row(task)['title']).toBe('Theirs');
});

it('L17 §5.10.8: a pass reads at most a hundred tasks and the next one goes on', async () => {
  await s.link(account);
  for (let n = 2; n <= 130; n += 1) {
    s.tracker.add(`i${n.toString()}`);
    await s.import(account, `ENG-${n.toString()}`);
  }
  await s.after(PASS);
  s.tracker.calls.length = 0;
  await s.after(PASS);
  expect(s.tracker.count('read')).toBe(100);
  await s.after(PASS);
  const read = new Set(
    s.tracker.calls.filter(({ op }) => op === 'read').map(({ detail }) => detail),
  );
  expect(read.size).toBe(129);
});
