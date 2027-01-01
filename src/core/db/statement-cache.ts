import type Database from 'better-sqlite3';

/**
 * Prepared statements of the writer connection, kept by their text (L27 §5.3, R5516). A command
 * reads through many small functions that each prepare what they need, and to prepare took a third
 * of the time of the database.
 *
 * A caller gets an object of its own, because the driver keeps the mode (`pluck`, `raw`, ...) in the
 * statement. `run`, `get` and `all` end before they return, so callers can share a statement for
 * them. An iterator stays open between two rows and gets a statement that nobody else has.
 */

export const STATEMENTS_KEPT = 500;

type Driver = Database.Statement<unknown[]>;
type Shape = 'rows' | 'pluck' | 'raw' | 'expand';
type Integers = 'default' | 'safe' | 'numbers';

/** What changes the tables. A kept statement would prepare although its table is gone. */
const DDL = /^\s*(?:--[^\n]*\n\s*)*(?:create|drop|alter|attach|detach|vacuum|reindex)\b/i;
const DDL_WITHIN = /\b(?:create|drop|alter|attach|detach)\b/i;
const KEPT = /^\s*(?:select|insert|update|delete|replace|with|savepoint|release)\b/i;

export function keepStatements(conn: Database.Database, limit = STATEMENTS_KEPT): void {
  const kept = new Map<string, Driver>();
  const { prepare, exec } = conn;

  function fresh(sql: string, shape: Shape, integers: Integers): Driver {
    const statement = prepare.call(conn, sql) as Driver;
    if (shape !== 'rows') statement[shape](true);
    if (integers !== 'default') statement.safeIntegers(integers === 'safe');
    return statement;
  }

  /** The statement that everyone shares. */
  function shared(sql: string, shape: Shape, integers: Integers): Driver {
    if (!KEPT.test(sql)) return fresh(sql, shape, integers);
    const key = `${shape} ${integers} ${sql}`;
    const known = kept.get(key);
    const statement = known ?? fresh(sql, shape, integers);
    // The last one used is at the end, and the first one goes.
    kept.delete(key);
    kept.set(key, statement);
    const [oldest] = kept.keys();
    if (kept.size > limit && oldest !== undefined) kept.delete(oldest);
    return statement;
  }

  class Kept {
    #shape: Shape = 'rows';
    #integers: Integers = 'default';
    /** For what cannot be shared: an iterator, bound values. */
    #own: Driver | undefined;

    constructor(readonly source: string) {
      // A mistake in the text is told here, as the driver does.
      this.#statement();
    }
    #statement(): Driver {
      return shared(this.source, this.#shape, this.#integers);
    }
    #mine(): Driver {
      return (this.#own ??= fresh(this.source, this.#shape, this.#integers));
    }
    #as(shape: Shape, on: boolean): this {
      if (on) this.#shape = shape;
      else if (this.#shape === shape) this.#shape = 'rows';
      return this.#changed();
    }
    #changed(): this {
      this.#own = undefined;
      this.#statement();
      return this;
    }

    run(...values: unknown[]) {
      const done = this.#statement().run(...values);
      if (DDL.test(this.source)) kept.clear();
      return done;
    }
    get(...values: unknown[]) {
      return this.#statement().get(...values);
    }
    all(...values: unknown[]) {
      return this.#statement().all(...values);
    }
    iterate(...values: unknown[]) {
      return this.#mine().iterate(...values);
    }
    bind(...values: unknown[]) {
      return this.#mine().bind(...values);
    }
    pluck(on = true) {
      return this.#as('pluck', on);
    }
    raw(on = true) {
      return this.#as('raw', on);
    }
    expand(on = true) {
      return this.#as('expand', on);
    }
    safeIntegers(on = true) {
      this.#integers = on ? 'safe' : 'numbers';
      return this.#changed();
    }
    columns() {
      return this.#statement().columns();
    }
    get reader() {
      return this.#statement().reader;
    }
    get readonly() {
      return this.#statement().readonly;
    }
    get busy() {
      return this.#own?.busy ?? false;
    }
  }

  conn.prepare = ((sql: string) => new Kept(sql)) as unknown as typeof conn.prepare;
  conn.exec = (sql) => {
    if (DDL_WITHIN.test(sql)) kept.clear();
    return exec.call(conn, sql);
  };
}
