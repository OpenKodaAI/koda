import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbObserver } from './ports';
import { migratedTestDb } from './testing';

let t: ReturnType<typeof migratedTestDb>;
let seen: { sql: string; ms: number; ok: boolean }[];
let transactions: { ms: number; durable: boolean }[];
/** Each call of `nap(ms)` in SQL takes this much of the fake time. */
function sleepy() {
  let at = 0;
  t.db.conn.function('nap', (ms: number) => {
    at += ms;
    return ms;
  });
  const observer: DbObserver = {
    elapsed: () => at,
    statement: (sql, ms, ok) => void (ms > 0 && seen.push({ sql, ms, ok })),
    transaction: (ms, durable) => void transactions.push({ ms, durable }),
  };
  return { observer, pass: (ms: number) => (at += ms) };
}
beforeEach(() => {
  t = migratedTestDb();
  seen = [];
  transactions = [];
});
afterEach(() => t.close());

describe('statement timer', () => {
  it('L27 §5.3: measures every way to run a statement, also one prepared before', () => {
    const { conn } = t.db;
    const { observer } = sleepy();
    const early = conn.prepare('select nap(?) as n');
    early.get(3);
    t.db.observe(observer);
    expect(early.get(3)).toEqual({ n: 3 });
    expect(conn.prepare('select nap(?)').pluck().get(4)).toBe(4);
    expect(conn.prepare('select nap(?) as n').all(5)).toEqual([{ n: 5 }]);
    conn.exec('select nap(6)');
    conn.pragma('user_version');
    conn.prepare('create temp table naps(n)').run();
    conn.prepare('insert into naps select nap(?)').run(7);
    expect(seen).toEqual([
      { sql: 'select nap(?) as n', ms: 3, ok: true },
      { sql: 'select nap(?)', ms: 4, ok: true },
      { sql: 'select nap(?) as n', ms: 5, ok: true },
      { sql: 'select nap(6)', ms: 6, ok: true },
      { sql: 'insert into naps select nap(?)', ms: 7, ok: true },
    ]);
    t.db.observe(undefined);
    early.get(3);
    expect(seen).toHaveLength(5);
  });

  it('L27 §5.3: a loop over rows counts the steps, and not what the reader does between them', () => {
    const { observer, pass } = sleepy();
    t.db.observe(observer);
    const rows = t.db.conn
      .prepare('select nap(value) as n from json_each(?)')
      .iterate('[2,3,4]') as IterableIterator<{ n: number }>;
    const read: number[] = [];
    for (const { n } of rows) {
      pass(1_000);
      read.push(n);
    }
    expect([read, seen]).toEqual([[2, 3, 4], [expect.objectContaining({ ms: 9, ok: true })]]);
    for (const { n } of t.db.conn
      .prepare('select nap(value) as n from json_each(?)')
      .iterate('[2,3,4]') as IterableIterator<{ n: number }>)
      if (n === 2) break;
    expect(seen.at(-1)).toMatchObject({ ms: 2 });
    // The connection is free again after both.
    expect(() => t.db.write(() => undefined)).not.toThrow();
  });

  it('tells a statement that failed, with its own error', () => {
    const { observer } = sleepy();
    t.db.observe(observer);
    expect(() => t.db.conn.prepare("select nap(?), json_extract('no', '$')").get(20)).toThrow(
      /malformed JSON/,
    );
    expect(seen).toEqual([expect.objectContaining({ ms: 20, ok: false })]);
  });

  it('L27 §5.3: a durable transaction is one time, its hooks and later statements are their own', () => {
    const { observer } = sleepy();
    t.db.observe(observer);
    t.db.writeDurable((tx) => {
      tx.conn.prepare('select nap(?)').get(20);
      tx.conn.prepare('select nap(?)').get(20);
      tx.afterCommit(() => void t.db.conn.prepare('select nap(?) as hook').get(1));
    });
    expect(transactions).toEqual([{ ms: 40, durable: true }]);
    expect(seen).toEqual([expect.objectContaining({ sql: 'select nap(?) as hook' })]);
    t.db.write((tx) => tx.conn.prepare('select nap(?)').get(9));
    expect(transactions.at(-1)).toEqual({ ms: 9, durable: false });
    expect(seen.at(-1)).toMatchObject({ ms: 9 });
  });
});
