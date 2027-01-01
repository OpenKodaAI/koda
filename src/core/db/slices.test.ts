import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeInSlices } from './slices';
import { migratedTestDb, type MigratedTestDb } from './testing';
import type { WriteTx } from './ports';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const put = (tx: WriteTx, n: number) =>
  tx.conn
    .prepare('insert into kernel_meta (key, value, updated_at) values (?, ?, 0)')
    .run(`n:${String(n)}`, '0');
const there = () =>
  t.db.conn
    .prepare("select substr(key, 3) from kernel_meta where key like 'n:%' order by rowid")
    .pluck()
    .all()
    .map(Number);
const numbers = (length: number) => Array.from({ length }, (_, n) => n);

it('R5682: goes on until the slice is over, and lets other work in before the next one', async () => {
  const seen: number[] = [];
  const write = vi.spyOn(t.db, 'write');
  setImmediate(() => seen.push(there().length));
  const job = writeInSlices(t, numbers(7), (tx, n) => {
    put(tx, n);
    t.clock.advance(1);
  });
  await job;
  expect(there()).toEqual(numbers(7));
  expect(write).toHaveBeenCalledTimes(3);
  expect(seen).toEqual([3]);
});

it('R5682: a transaction has at most 500 rows', async () => {
  const write = vi.spyOn(t.db, 'write');
  await writeInSlices(t, numbers(6), put, { weight: () => 200 });
  expect(write).toHaveBeenCalledTimes(2);
});

it('R5682: an item that fails leaves nothing, and the ones around it stay', async () => {
  const failed = vi.fn();
  const told: number[] = [];
  const work = (tx: WriteTx, n: number) => {
    put(tx, n);
    tx.afterCommit(() => told.push(n));
    if (n === 2) throw new Error('bad');
  };
  await writeInSlices(t, numbers(5), work, { failed });
  expect(there()).toEqual([0, 1, 3, 4]);
  expect(told).toEqual([0, 1, 3, 4]);
  expect(failed).toHaveBeenCalledExactlyOnceWith(2, new Error('bad'));
  await expect(writeInSlices(t, [5, 2, 6], work)).rejects.toThrow('bad');
  expect(there()).toEqual([0, 1, 3, 4, 5]);
});

it('R5682: `before` ends the job between two slices', async () => {
  let left = 2;
  const before = () => {
    if (left-- === 0) throw new Error('offline');
  };
  const work = (tx: WriteTx, n: number) => {
    put(tx, n);
    t.clock.advance(3);
  };
  await expect(writeInSlices(t, numbers(5), work, { before })).rejects.toThrow('offline');
  expect(there()).toEqual([0, 1]);
});

it('R5681: who follows the feed is woken once for several slices, and always at the end', async () => {
  const heads: number[] = [];
  t.bus.on('feed.appended', ({ head }) => heads.push(head));
  const work = (tx: WriteTx, n: number) => {
    t.feed.append(tx, [{ topic: 'tasks', entityId: String(n), op: 'upsert' }]);
    t.clock.advance(3);
    if (n === 10) throw new Error('bad');
  };
  await expect(writeInSlices(t, numbers(20), work)).rejects.toThrow('bad');
  expect(heads).toEqual([8, 10]);
});
