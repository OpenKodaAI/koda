import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { WHOLE_FILE_AFTER_START_MS } from '../../storage';
import { createInProcessClient, openTestCore } from '../testing';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';

/** Work on every page of the database runs away from the Core thread (L02 §5.3, L27 §5.3). */
let t: ReturnType<typeof openTestCore>;
let statements: string[];
beforeEach(() => {
  t = openTestCore();
  statements = [];
  t.core.db.observe({
    elapsed: () => 0,
    statement: (sql: string) => void statements.push(sql),
    transaction: () => undefined,
  });
});
afterEach(() => t.close());

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const user = () => createInProcessClient(t.core, 'local-desktop');
const onCore = (what: RegExp) => statements.filter((sql) => what.test(sql));

async function done(jobId: string) {
  const status = t.core.db.conn.prepare('select status from jobs where id = ?').pluck();
  await expect
    .poll(
      () => {
        t.clock.advance(0);
        return status.get(jobId);
      },
      { timeout: 20_000 },
    )
    .toBe('done');
}

it('L02 §5.3: a backup is written by a reader thread and is announced', async () => {
  const { jobId } = (await user().storage.backup({})).value;
  await done(jobId);
  const { items } = await user().storage.listBackups({});
  expect(items.map((item) => item.kind)).toContain('manual');
  expect(onCore(/^insert into events/i)).not.toEqual([]);
  expect(onCore(/vacuum/i)).toEqual([]);
});

it('L27 B1, B23, R5687: work that reads the whole file waits too, and is due all the time', async () => {
  const count = (state: string) =>
    t.core.db.conn
      .prepare<[string], number>(
        `select count(*) from jobs where run_at = 0 and status = ?
         and kind in ('blobs.gc', 'blobs.reconcile', 'storage.weeklyCheck')`,
      )
      .pluck()
      .get(state);
  t.core.db.write(({ conn }) => conn.prepare('update jobs set run_at = 0').run());
  t.clock.advance(WHOLE_FILE_AFTER_START_MS - 1);
  for (let n = 0; n < 20; n++) await new Promise((resolve) => setImmediate(resolve));
  expect(count('queued')).toBe(3);
  t.clock.advance(60_000);
  await expect.poll(() => count('queued'), { timeout: 20_000 }).toBe(0);
});

it('L27 B1: the daily backup waits until the start is over, and is made then', async () => {
  const daily = async () =>
    (await user().storage.listBackups({})).items.filter(({ kind }) => kind === 'daily').length;
  t.clock.advance(WHOLE_FILE_AFTER_START_MS - 1);
  await new Promise((resolve) => setImmediate(resolve));
  const running =
    "select count(*) from jobs where kind = 'storage.dailyBackup' and status = 'leased'";
  expect(t.core.db.conn.prepare(running).pluck().get()).toBe(0);
  expect(await daily()).toBe(0);
  t.clock.advance(60_000);
  await expect.poll(daily, { timeout: 20_000 }).toBe(1);
});

it('L02 §5.9: both integrity checks run in a reader thread', async () => {
  for (const full of [false, true]) {
    await done((await user().storage.checkIntegrity({ full })).value.jobId);
  }
  expect(onCore(/quick_check|integrity_check|foreign_key_check/i)).toEqual([]);
});

it('L02 §5.10: the copy of an export is made and packed in a reader thread', async () => {
  const desk = await desktop();
  const path = join(desk.home, 'move.zip');
  desk.dialogs.save = path;
  desk.dialogs.confirmed = true;
  const seen: string[] = [];
  desk.core.db.observe({
    elapsed: () => 0,
    statement: (sql: string) => void seen.push(sql),
    transaction: () => undefined,
  });
  const { value } = await desk.client.storage.export({
    destination: { pick: true },
    includeWorkspaceFiles: false,
  });
  await desk.waitForJob(value.jobId);
  expect(existsSync(path)).toBe(true);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((sql) => /vacuum/i.test(sql))).toEqual([]);
});
