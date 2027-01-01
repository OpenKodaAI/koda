import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Real from 'better-sqlite3';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { addon } from '../../scripts/host-bundle/portable/database';
import { scan } from '../../scripts/host-bundle/portable/sql';

/** The version of Node that tests the repository may be older than the one a host needs. */
const canSerialize = 'serialize' in DatabaseSync.prototype;
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Db = Real.Database;
const open = (portable: boolean, file: string | Buffer = ':memory:', options: Real.Options = {}) =>
  new Real(file, portable ? { ...options, nativeBinding: addon as unknown as string } : options);

/** What a call gives: its value, or the class, the code and the text of its error. */
function outcome(call: () => unknown): unknown {
  try {
    return { value: call() };
  } catch (error) {
    const { name, message, code } = error as Error & { code?: string };
    return { name, message, code };
  }
}

/** Runs the same on the native module and on the SQLite of Node, and compares. */
function same(steps: (db: Db) => unknown[]) {
  const [native, portable] = [false, true].map((which) => {
    const db = open(which);
    onTestFinished(() => void db.close());
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, n, b BLOB)');
    return steps(db);
  });
  expect(portable).toEqual(native);
  return portable;
}

describe('better-sqlite3 on the SQLite of Node (L29 §5.6, R5285)', () => {
  it('writes and reads every kind of value as the native module does', () => {
    const rows = same((db) => {
      const add = db.prepare('INSERT INTO t (name, n, b) VALUES (?, ?, ?)');
      return [
        add.run('int', 5, null),
        add.run('float', 1.5, Buffer.from('blob')),
        add.run('big', 9_007_199_254_740_993n, Buffer.alloc(0)),
        add.run(['nothing', undefined, new Uint8Array([1, 2])]),
        db.prepare('SELECT *, typeof(n) AS kind, typeof(b) AS blob FROM t').all(),
        db.prepare('SELECT n FROM t').safeIntegers().all(),
        db.prepare('SELECT n FROM t WHERE name = ?').pluck().get('int'),
        db.prepare('SELECT id, name FROM t').raw().all(),
        db.prepare('SELECT t.id, 1 AS one FROM t').expand().all(),
        db.prepare('SELECT id FROM t WHERE id = 99').get(),
        db.prepare('SELECT id, 1 AS one FROM t').columns(),
      ];
    });
    expect(rows).toHaveLength(11);
  });

  it('binds by name and by place, and refuses the same things with the same words', () => {
    same((db) => {
      const named = db.prepare('INSERT INTO t (id, name) VALUES (:id, @name)');
      const mixed = db.prepare('SELECT ? AS a, $b AS b, ? AS c, $b AS d');
      const bound = db.prepare('SELECT ? AS a').bind(3);
      return [
        () => named.run({ id: 1, name: 'x', more: true }),
        () => named.run({ id: 1 }),
        () => named.run(1, 'x'),
        () => named.run({ id: 1 }, { name: 'x' }),
        () => named.run(new Date(0)),
        () => mixed.get(1, { b: 2 }, 3),
        () => mixed.get(1, { b: 2 }),
        () => mixed.get(1, { b: 2 }, 3, 4),
        () => mixed.get(true, { b: 2 }, 3),
        () => mixed.get(2n ** 70n, { b: 2 }, 3),
        () => bound.get(),
        () => bound.get(4),
        () => bound.bind(4),
      ].map(outcome);
    });
  });

  it('counts changes and gives the errors of SQLite their full names', () => {
    same((db) => {
      const insert = db.prepare('INSERT INTO t (name) VALUES (?)');
      return [
        () => insert.run('a'),
        () => insert.run('a'),
        () => insert.run(null),
        () => db.prepare('CREATE TABLE u (x REFERENCES t (id))').run(),
        () => db.prepare('INSERT INTO u VALUES (99)').run(),
        () => db.prepare('UPDATE t SET n = 1').run(),
        () => db.prepare("WITH w AS (SELECT 1) UPDATE t SET n = 2 WHERE name = 'none'").run(),
        () => db.prepare('WITH w AS (SELECT 1) SELECT * FROM w').run(),
        () => db.prepare('SELECT 1').run(),
        () => db.prepare('SELEC 1'),
        () => db.prepare(''),
        () => db.prepare('-- only words'),
        () => db.prepare('SELECT 1; SELECT 2'),
        () => db.prepare('SELECT 1; -- the end\n').get(),
        () => db.prepare('DELETE FROM t').all(),
        () => db.prepare('DELETE FROM t').pluck(),
        () => db.exec('INSERT INTO nowhere VALUES (1)'),
        () => db.prepare('INSERT INTO t (name) VALUES (?) RETURNING id, name').get('b'),
      ].map(outcome);
    });
  });

  it('keeps transactions, savepoints and pragmas', () => {
    same((db) => {
      const add = db.prepare('INSERT INTO t (name) VALUES (?)');
      const both = db.transaction((fail: boolean) => {
        add.run('outer');
        const inner = db.transaction(() => {
          add.run('inner');
          throw new Error('back');
        });
        expect(inner).toThrow('back');
        if (fail) throw new Error('all back');
        return db.inTransaction;
      });
      return [
        () => both(true),
        () => both.immediate(false),
        () => db.inTransaction,
        () => db.prepare('SELECT name FROM t').pluck().all(),
        () => db.pragma('user_version = 7'),
        () => db.pragma('user_version', { simple: true }),
        () => db.pragma('foreign_keys', { simple: true }),
        () => db.pragma('table_info(t)'),
        () => db.pragma('trusted_schema = OFF'),
      ].map(outcome);
    });
  });

  it('locks the connection while rows are read', () => {
    same((db) => {
      const add = db.prepare('INSERT INTO t (name) VALUES (?)');
      ['a', 'b', 'c'].forEach((name) => add.run(name));
      const read = db.prepare('SELECT name FROM t').pluck();
      const rows = read.iterate();
      return [
        () => rows.next(),
        () => read.get(),
        () => add.run('d'),
        () => db.exec('DELETE FROM t'),
        () => db.prepare('SELECT count(*) FROM t').pluck().get(),
        () => rows.return?.(),
        () => rows.next(),
        () => add.run('d').changes,
        () => [...read.iterate()],
      ].map(outcome);
    });
  });

  it('calls the functions of Koda, and passes on what they throw', () => {
    same((db) => {
      db.function('twice', { deterministic: true }, (x: unknown) => Number(x) * 2);
      db.function('wrong', () => ({}));
      db.function('stop', () => {
        throw new RangeError('enough');
      });
      db.function('inside', () => db.prepare('SELECT 1').get());
      return ['twice(4)', 'twice()', 'wrong()', 'stop()', 'inside()'].map((call) =>
        outcome(() => db.prepare(`SELECT ${call} AS x`).get()),
      );
    });
  });

  it('opens files: read only, missing, closed, and locked by another connection', () => {
    const all = [false, true].map((portable) => {
      const folder = mkdtempSync(join(tmpdir(), 'koda-portable-'));
      folders.push(folder);
      const file = join(folder, 'a.db');
      const db = open(portable, file);
      db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1)');
      const reader = open(portable, file, { readonly: true });
      const other = open(portable, file, { timeout: 0 });
      const { memory, readonly, open: isOpen } = reader;
      const found = [
        { memory, readonly, isOpen },
        outcome(() => reader.exec('DELETE FROM t')),
        outcome(() => open(portable, join(folder, 'b.db'), { fileMustExist: true })),
        outcome(() => open(portable, join(folder, 'no/b.db'))),
        outcome(() => db.exec('BEGIN EXCLUSIVE')) && outcome(() => other.exec('BEGIN IMMEDIATE')),
        outcome(() => db.prepare('SELECT x FROM t').get()),
      ];
      const kept = db.prepare('SELECT x FROM t');
      [db, reader, other].forEach((one) => one.close());
      return [
        ...found,
        db.open,
        db.inTransaction,
        outcome(() => kept.get()),
        outcome(() => db.close().open),
      ];
    });
    expect(all[1]).toEqual(all[0]);
  });

  it.skipIf(!canSerialize)('copies a database into memory and opens the copy', () => {
    same((db) => {
      db.prepare('INSERT INTO t (name) VALUES (?)').run('kept');
      const copy = db.serialize();
      const again = open(true, copy, { readonly: true });
      onTestFinished(() => void again.close());
      return [
        again.prepare('SELECT name FROM t').pluck().get(),
        outcome(() => again.exec('DELETE FROM t')),
      ];
    });
  });
});

describe('what the text of a statement says', () => {
  it.each([
    ['SELECT \':a ?\' , ":b", [c?], `d?` -- ?\n, /* ? */ ?', 'select', 1, [], false],
    ['INSERT INTO t VALUES (:a, @b, $c, :a, ?2)', 'insert', 0, [':a', '@b', '$c', '?2'], false],
    [
      'CREATE TEMP TRIGGER x AFTER INSERT ON t BEGIN SELECT 1; SELECT 2; END; ;',
      'create',
      0,
      [],
      false,
    ],
    ['CREATE TRIGGER x AFTER INSERT ON t BEGIN SELECT 1; END; DROP TABLE t', 'create', 0, [], true],
    [' ;; ', '', 0, [], false],
  ])('%s', (sql, keyword, anonymous, named, more) => {
    expect(scan(sql)).toEqual({ keyword, anonymous, named, more });
  });
});
