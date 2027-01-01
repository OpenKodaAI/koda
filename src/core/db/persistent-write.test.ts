import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writePersistently } from './persistent-write';
import { fullDisk, migratedTestDb, type MigratedTestDb } from './testing';

let t: MigratedTestDb;
beforeEach(() => (t = migratedTestDb()));
afterEach(() => t.close());

const count = () => t.db.conn.prepare("select count(*) from kernel_meta where key = 'a'").pluck();
const put = () =>
  t.db.write(({ conn }) => {
    conn.prepare("insert into kernel_meta (key, value, updated_at) values ('a', '1', 0)").run();
  });

it('R5768: writes at once, and after a full disk as soon as it has room', () => {
  const room = fullDisk(t.db);
  writePersistently(t, 'test', put);
  t.clock.advance(3_600_000);
  expect(count().get()).toBe(0);
  room();
  t.clock.advance(30_000);
  expect(count().get()).toBe(1);
  expect(t.clock.pendingTimers()).toBe(0);
});

it('R5768: waits for the transaction that is open, and nothing comes after it was stopped', () => {
  t.db.write(() => {
    writePersistently(t, 'test', put);
    expect(count().get()).toBe(0);
  });
  expect(count().get()).toBe(1);
  const work = vi.fn(() => {
    throw new Error('refused');
  });
  const stop = writePersistently(t, 'test', work);
  stop();
  t.clock.advance(60_000);
  expect(work).toHaveBeenCalledTimes(1);
});
