import type Database from 'better-sqlite3';
import type { DbObserver } from './ports';

/**
 * The one place where every statement of the writer connection passes (L27 §5.3). SQLite runs on
 * the Core thread, so nothing else happens there while a statement runs.
 *
 * A statement stays the object of the driver and gets four functions that all statements of its
 * connection share. Without an observer such a function only calls the one of the driver.
 */

type Statement = Database.Statement<unknown[]>;
type Rows = IterableIterator<unknown>;
type Call = (this: Statement, ...args: unknown[]) => unknown;
type Name = 'run' | 'get' | 'all' | 'iterate';

export function timeStatements(
  conn: Database.Database,
  observer: () => DbObserver | undefined,
): void {
  let driver: Record<Name, Call> | undefined;

  function measured<T>(sql: string, work: () => T): T {
    const by = observer();
    if (!by) return work();
    const started = by.elapsed();
    let ok = false;
    try {
      const result = work();
      ok = true;
      return result;
    } finally {
      by.statement(sql, by.elapsed() - started, ok);
    }
  }

  const timed = (name: 'run' | 'get' | 'all'): Call =>
    function (...args) {
      const call = (driver as Record<Name, Call>)[name];
      return observer()
        ? measured(this.source, () => call.apply(this, args))
        : call.apply(this, args);
    };

  /** Only the steps count. What the reader does between two rows is not the statement. */
  const iterate: Call = function (...args) {
    const { source } = this;
    const rows = (driver as Record<Name, Call>).iterate.apply(this, args) as Rows;
    const by = observer();
    if (!by) return rows;
    let spent = 0;
    let told = false;
    const tell = (ok: boolean) => {
      if (told) return;
      told = true;
      by.statement(source, spent, ok);
    };
    const timedRows: Rows = {
      next() {
        const started = by.elapsed();
        let ok = false;
        let last = true;
        try {
          const row = rows.next();
          ok = true;
          last = row.done === true;
          return row;
        } finally {
          spent += by.elapsed() - started;
          if (last) tell(ok);
        }
      },
      return(value) {
        const end = rows.return?.(value) ?? { done: true, value };
        tell(true);
        return end;
      },
      [Symbol.iterator]: () => timedRows,
    };
    return timedRows;
  };

  const calls = { run: timed('run'), get: timed('get'), all: timed('all'), iterate };
  const { prepare, exec, pragma } = conn;
  conn.prepare = ((sql: string) => {
    const statement = prepare.call(conn, sql) as unknown as Statement & Record<Name, Call>;
    // The functions of the driver are the same for every statement.
    const { run, get, all, iterate } = statement;
    driver ??= { run, get, all, iterate };
    return Object.assign(statement, calls);
  }) as typeof conn.prepare;
  conn.exec = (sql) => measured(sql, () => exec.call(conn, sql));
  conn.pragma = (source, options) =>
    measured(`pragma ${source}`, () => pragma.call(conn, source, options));
}
