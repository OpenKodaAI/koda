/** A statement of better-sqlite3 on top of one of `node:sqlite`. */
import type { SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import type { NativeDatabase } from './database.ts';
import { scan, type Scan } from './sql.ts';
import { bind, fromSql, type Bound } from './values.ts';

type Mode = 'flat' | 'pluck' | 'expand' | 'raw';
type Row = SQLOutputValue[];
const NO_DATA = 'This statement does not return data. Use run() instead';
const BUSY = 'This statement is busy executing a query';

export class NativeStatement {
  readonly reader: boolean;
  readonly source: string;
  readonly database: object;
  readonly #db: NativeDatabase;
  readonly #inner: StatementSync;
  readonly #scan: Scan;
  #bound: Bound | undefined;
  #mode: Mode = 'flat';
  #safe: boolean;
  #locked = false;

  constructor(db: NativeDatabase, source: string, database: object, pragma: boolean) {
    this.#db = db;
    this.#scan = scan(source);
    if (this.#scan.keyword === '')
      throw new RangeError('The supplied SQL string contains no statements');
    this.#inner = db.run(() => db.inner.prepare(source));
    if (this.#scan.more)
      throw new RangeError('The supplied SQL string contains more than one statement');
    // As BigInt, a number above 2^53 is rounded like in better-sqlite3 and does not throw.
    this.#inner.setReadBigInts(true);
    this.#inner.setReturnArrays(true);
    this.reader = pragma || this.#inner.columns().length > 0;
    this.source = source;
    this.database = database;
    this.#safe = db.safe;
  }

  /** The iterators of a statement keep it, like in better-sqlite3. */
  get busy(): boolean {
    return this.#db.open && this.#locked;
  }

  run(...args: unknown[]) {
    const params = this.#start(args, false);
    this.#db.requireNoIterators();
    const { changes, lastInsertRowid } = this.#db.run(() => {
      const before = this.#scan.keyword === 'with' ? this.#db.totalChanges() : undefined;
      const done = this.#inner.run(...params);
      return { ...done, changes: this.#changes(done.changes, before) };
    });
    const id = BigInt(lastInsertRowid);
    return { changes, lastInsertRowid: this.#safe ? id : Number(id) };
  }

  /** SQLite keeps the number of the last change, so other statements must not report it again. */
  #changes(changes: number | bigint, before: number | undefined): number {
    if (before !== undefined) return this.#db.totalChanges() === before ? 0 : Number(changes);
    return ['insert', 'update', 'delete', 'replace'].includes(this.#scan.keyword)
      ? Number(changes)
      : 0;
  }

  get(...args: unknown[]): unknown {
    const params = this.#start(args, true);
    const row = this.#db.run(() => this.#inner.get(...params)) as Row | undefined;
    return row === undefined ? undefined : this.#shape()(row);
  }

  all(...args: unknown[]): unknown[] {
    const params = this.#start(args, true);
    const rows = this.#db.run(() => this.#inner.all(...params)) as unknown as Row[];
    return rows.map(this.#shape());
  }

  iterate(...args: unknown[]): IterableIterator<unknown> {
    const params = this.#start(args, true);
    const db = this.#db;
    const rows = db.run(() => this.#inner.iterate(...params)) as unknown as Iterator<Row>;
    const shape = this.#shape();
    let alive = true;
    const finish = (): IteratorResult<unknown> => {
      if (alive) {
        alive = false;
        this.#locked = false;
        db.iterators -= 1;
      }
      return { value: undefined, done: true };
    };
    this.#locked = true;
    db.iterators += 1;
    const next = (): IteratorResult<unknown> => {
      db.requireIdle();
      if (!alive) return finish();
      try {
        const row = db.run(() => rows.next());
        return row.done === true ? finish() : { value: shape(row.value), done: false };
      } catch (error) {
        finish();
        throw error;
      }
    };
    return {
      next,
      return: () => {
        db.requireIdle();
        if (alive) db.run(() => rows.return?.());
        return finish();
      },
      [Symbol.iterator]() {
        return this;
      },
    };
  }

  bind(...args: unknown[]): this {
    if (this.#bound)
      throw new TypeError('The bind() method can only be invoked once per statement object');
    this.#ready();
    this.#bound = bind(args, this.#scan);
    return this;
  }

  pluck = (use?: boolean) => this.#as('pluck', use);
  expand = (use?: boolean) => this.#as('expand', use);
  raw = (use?: boolean) => this.#as('raw', use);

  safeIntegers(use = true): this {
    this.#ready();
    this.#safe = use;
    return this;
  }

  columns() {
    if (!this.reader)
      throw new TypeError('The columns() method is only for statements that return data');
    this.#db.requireIdle();
    return this.#inner
      .columns()
      .map(({ name, column, table, database, type }) => ({ name, column, table, database, type }));
  }

  toString(): string {
    return this.source;
  }

  #as(mode: Mode, use = true): this {
    if (!this.reader)
      throw new TypeError(`The ${mode}() method is only for statements that return data`);
    this.#ready();
    if (use) this.#mode = mode;
    else if (this.#mode === mode) this.#mode = 'flat';
    return this;
  }

  #ready(): void {
    this.#db.requireIdle();
    if (this.#locked) throw new TypeError(BUSY);
  }

  /** The parameters as `node:sqlite` takes them. */
  #start(args: readonly unknown[], data: boolean): SQLInputValue[] {
    if (data && !this.reader) throw new TypeError(NO_DATA);
    this.#ready();
    if (this.#bound && args.length > 0)
      throw new TypeError('This statement already has bound parameters');
    const { named, anonymous } = this.#bound ?? bind(args, this.#scan);
    // The types of Node have an overload with the object first, which a spread cannot choose.
    return this.#scan.named.length > 0
      ? [named as unknown as SQLInputValue, ...anonymous]
      : anonymous;
  }

  /** Asked again for each execution: SQLite may have prepared the statement for a new schema. */
  #shape(): (row: Row) => unknown {
    const safe = this.#safe;
    if (this.#mode === 'pluck') return ([first]) => fromSql(first, safe);
    if (this.#mode === 'raw') return (row) => row.map((value) => fromSql(value, safe));
    const columns = this.#inner.columns();
    if (this.#mode === 'flat')
      return (row) =>
        Object.fromEntries(columns.map(({ name }, i) => [name, fromSql(row[i], safe)]));
    return (row) => {
      const tables: Record<string, Record<string, unknown>> = {};
      for (const [i, { name, table }] of columns.entries())
        (tables[table ?? '$'] ??= {})[name] = fromSql(row[i], safe);
      return tables;
    };
  }
}
