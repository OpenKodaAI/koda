import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { KodaError } from '../../kernel';
import { SITE, syncFixture, type SyncFixture, USER } from './testing';

/** Tasks whose link or account is gone (L17 §5.10.2, §5.10.7). */

let t: MigratedTestDb;
let s: SyncFixture;
let account: `acc_${string}`;

beforeEach(() => {
  t = migratedTestDb();
  s = syncFixture(t);
  account = s.account();
  s.tracker.add('i1');
});
afterEach(async () => {
  await s.sync.stop();
  t.close();
});
it('gives the tasks of a removed link to a new link of the same team', async () => {
  const first = await s.link(account);
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  await s.sources.remove({ id: first }, USER);
  await s.quiet();
  const second = await s.link(account);
  await s.after(1_000);
  s.tracker.edit('i1', { title: 'Renamed there' });
  await s.changed(account, 'i1');
  await s.sources.syncNow({ id: second }, USER);
  await s.quiet();
  const again = await s
    .import(account, 'ENG-1')
    .catch((error: unknown) => (error as KodaError).code);
  expect({ link: s.row(task)['external_link_id'], title: s.row(task)['title'], again }).toEqual({
    link: second,
    title: 'Renamed there',
    again: 'tasks.already_imported',
  });
});

it('takes them back after the account was removed and made again', async () => {
  await s.link(account);
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  t.db.write((tx) => s.sync.onAccountRemoving(tx, account));
  s.accounts.splice(0);
  s.tracker.edit('i1', { title: 'Renamed there' });
  const next = s.account();
  const link = await s.link(next);
  expect(s.row(task)).toMatchObject({
    external_link_id: link,
    external_account_id: next,
    title: 'Renamed there',
  });
});

it('leaves a task of another workspace alone', async () => {
  const first = await s.link(account);
  const task = await s.import(account, 'ENG-1');
  await s.sources.remove({ id: first }, USER);
  s.accounts.splice(0);
  s.tracker.site = `${SITE}-other`;
  await s.link(s.account());
  expect(s.row(task)).toMatchObject({ external_link_id: null, external_account_id: null });
});

it('gives a task without a link back to its issue when the user imports it again', async () => {
  const first = await s.link(account);
  const task = await s.import(account, 'ENG-1');
  await s.after(1_000);
  await s.sources.remove({ id: first }, USER);
  await s.tasks.update({ id: task, patch: { description: 'Written meanwhile' } }, USER);
  const found = await s.external.searchExternal(
    { source: 'linear', accountId: account, query: 'i1' },
    USER,
  );
  expect(found.map(({ imported }) => imported)).toEqual([null]);
  expect(await s.import(account, 'ENG-1')).toBe(task);
  expect(s.row(task)).toMatchObject({
    external_account_id: account,
    description: s.tracker.require('i1').description,
  });
  // What the user wrote meanwhile is in the history.
  expect(JSON.stringify(s.history(task))).toContain('Written meanwhile');
  await expect(s.import(account, 'ENG-1')).rejects.toMatchObject({
    code: 'tasks.already_imported',
  });
});
