import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepStatements } from './statement-cache';

let conn: Database.Database;
let prepared: string[];
beforeEach(() => {
  conn = new Database(':memory:');
  conn.exec('create table t (id integer primary key, name text); insert into t values (1, null)');
  prepared = [];
  const { prepare } = conn;
  conn.prepare = ((sql: string) => {
    prepared.push(sql);
    return prepare.call(conn, sql);
  }) as typeof conn.prepare;
  keepStatements(conn, 3);
});
afterEach(() => conn.close());

const NAMES = 'select name from t order by id';

describe('kept statements', () => {
  it('L27 §5.3: prepares a text once, whoever asks for it', () => {
    const add = 'insert into t (name) values (?)';
    for (const name of ['a', 'b', 'c']) conn.prepare(add).run(name);
    expect(conn.prepare(NAMES).all()).toHaveLength(4);
    expect(conn.prepare(NAMES).get()).toEqual({ name: null });
    expect(prepared).toEqual([add, NAMES]);
  });

  it('gives each caller its own mode', () => {
    const rows = conn.prepare(NAMES);
    const plain = conn.prepare(NAMES).pluck();
    const lists = conn.prepare(NAMES).raw();
    const big = conn.prepare('select id from t').pluck().safeIntegers();
    expect(rows.all()).toEqual([{ name: null }]);
    expect(plain.all()).toEqual([null]);
    expect(lists.all()).toEqual([[null]]);
    expect(big.get()).toBe(1n);
    expect(conn.prepare('select id from t').pluck().get()).toBe(1);
    expect(plain.pluck(false).all()).toEqual([{ name: null }]);
    expect(rows.columns().map(({ name }) => name)).toEqual(['name']);
    expect(rows.reader).toBe(true);
  });

  it('reads the same text while an iterator of it is open', () => {
    conn.exec("insert into t values (2, 'b'), (3, 'c')");
    const statement = conn.prepare(NAMES).pluck();
    const seen: unknown[] = [];
    for (const name of statement.iterate()) {
      seen.push([name, statement.all().length, conn.prepare(NAMES).all().length]);
      for (const inner of conn.prepare(NAMES).pluck().iterate()) seen.push(inner);
    }
    expect(seen).toEqual([[null, 3, 3], null, 'b', 'c', ['b', 3, 3], null, 'b', 'c', ['c', 3, 3], null, 'b', 'c']); // prettier-ignore
    expect(statement.busy).toBe(false);
  });

  it('forgets everything when the tables change', () => {
    conn.prepare('select * from t').get();
    conn.exec('alter table t add column age integer');
    expect(conn.prepare('select * from t').get()).toEqual({ id: 1, name: null, age: null });
    conn.prepare('drop table t').run();
    expect(() => conn.prepare('select * from t')).toThrow('no such table');
    conn.exec('create table t (other text)');
    conn.prepare("insert into t values ('x')").run();
    expect(conn.prepare('select * from t').get()).toEqual({ other: 'x' });
  });

  it('tells a mistake when it prepares, and keeps no more than its limit', () => {
    expect(() => conn.prepare('select nope from t')).toThrow('no such column');
    expect(() => conn.prepare("delete from t where name = 'x'").pluck()).toThrow();
    prepared.length = 0;
    for (const n of [1, 2, 3, 4, 1]) conn.prepare(`select ${String(n)}`).get();
    expect(prepared).toEqual(['select 1', 'select 2', 'select 3', 'select 4', 'select 1']);
    conn.prepare('select 4').get();
    expect(prepared).toHaveLength(5);
  });
});
