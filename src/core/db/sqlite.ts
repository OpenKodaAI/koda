import { chmodSync } from 'node:fs';
import Database from 'better-sqlite3';
import { isKodaError, KodaError, type Clock, type Logger } from '../kernel';
import { WRITER_PRAGMAS } from './pragmas.ts';
import { enableVectors } from './vectors';
import type { Db, DbObserver, WriteBatchesOptions, WriteTx } from './ports';
import { keepStatements } from './statement-cache';
import { timeStatements } from './statement-timer';

const MIN_SQLITE = [3, 45, 0] as const;
const SLOW_TX_MS = 25;
function sqliteVersionOk(version: string): boolean {
  const parts = version.split('.').map(Number);
  for (let i = 0; i < MIN_SQLITE.length; i++) {
    const have = parts[i] ?? 0;
    if (have !== (MIN_SQLITE[i] ?? 0)) return have > (MIN_SQLITE[i] ?? 0);
  }
  return true;
}

function isThenable(value: unknown): boolean {
  return typeof (value as { then?: unknown } | null)?.then === 'function';
}

function sqliteCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Maps the driver's busy and full errors to their catalogued codes (L02 §3.1). */
function mapDriverError(error: unknown): unknown {
  const code = sqliteCode(error);
  if (code?.startsWith('SQLITE_BUSY')) return new KodaError('db.busy', { detail: code });
  if (code === 'SQLITE_FULL') return new KodaError('storage.disk_full', { detail: code });
  return error;
}

/**
 * The database takes no write now: the disk is full, or another program holds the file. It says
 * nothing about what was to be written, so the same write can succeed later (R5766).
 */
export function isUnwritable(error: unknown): boolean {
  const cause = mapDriverError(error);
  return isKodaError(cause) && (cause.code === 'storage.disk_full' || cause.code === 'db.busy');
}

interface Hook {
  run: () => void;
  once: boolean;
}
/** The hooks of each open transaction, for `attempt`. */
const hooksOf = new WeakMap<WriteTx, Hook[]>();

/**
 * A part of a transaction that fails alone: when `work` throws, what it wrote and what it wanted
 * after the commit is gone, and the transaction goes on without it. The error is thrown here too.
 * An error that ended the whole transaction leaves `conn.inTransaction` false.
 */
export function attempt<T>(tx: WriteTx, work: () => T): T {
  const hooks = hooksOf.get(tx);
  const before = hooks?.length ?? 0;
  tx.conn.prepare('savepoint attempt').run();
  try {
    const result = work();
    tx.conn.prepare('release attempt').run();
    return result;
  } catch (error) {
    if (tx.conn.inTransaction) tx.conn.exec('rollback to attempt; release attempt');
    if (hooks) hooks.length = before;
    throw error;
  }
}

export interface OpenDbOptions {
  clock: Clock;
  logger: Logger;
}

/** Yields to the event loop between batches (L02 §5.3); not a timer, so not the clock's. */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Opens the writer connection on `file` with the L02 §5.2 pragmas. File mode 0600 on POSIX. */
export function openDb(file: string, { clock, logger }: OpenDbOptions): Db {
  const conn = new Database(file);
  if (process.platform !== 'win32' && file !== ':memory:') chmodSync(file, 0o600);
  const version = conn.prepare('select sqlite_version() as v').pluck().get() as string;
  if (!sqliteVersionOk(version)) {
    conn.close();
    throw new KodaError('db.sqlite_too_old', { detail: `sqlite ${version}` });
  }
  for (const pragma of WRITER_PRAGMAS) conn.pragma(pragma);
  let observer: DbObserver | undefined;
  const committed: (() => void)[] = [];
  // A durable transaction waits for the disk, so it is judged as a whole (L27 §5.3).
  let inDurable = false;
  timeStatements(conn, () => (inDurable ? undefined : observer));
  keepStatements(conn);

  let inWrite = false;
  // After-commit hooks still running: a hook that writes must not run the idle hooks of the outer
  // transaction before that transaction's remaining after-commit hooks (they read "committed").
  let inHooks = 0;
  let beforeCommit: ((tx: WriteTx) => void) | undefined;
  const idle: (() => void)[] = [];
  function runIdle(): void {
    while (idle.length > 0 && !inWrite && inHooks === 0) {
      const fn = idle.shift();
      try {
        fn?.();
      } catch (error) {
        logger.error('db idle hook failed', { error });
      }
    }
  }
  function write<T>(
    fn: (tx: WriteTx) => T,
    { durable = false, later }: { durable?: boolean; later?: Set<() => void> | undefined } = {},
  ): T {
    if (inWrite) throw new KodaError('core.internal', { detail: 'nested db.write' });
    try {
      return writeOnce(fn, durable, later);
    } finally {
      runIdle();
    }
  }
  function writeOnce<T>(
    fn: (tx: WriteTx) => T,
    durable: boolean,
    later: Set<() => void> | undefined,
  ): T {
    const hooks: Hook[] = [];
    const tx: WriteTx = {
      conn,
      afterCommit: (run, once = false) => hooks.push({ run, once }),
    };
    hooksOf.set(tx, hooks);
    const started = clock.monotonic();
    const from = observer?.elapsed();
    inWrite = true;
    inDurable = durable;
    let result: T;
    try {
      try {
        conn.exec('BEGIN IMMEDIATE');
      } catch (error) {
        throw mapDriverError(error);
      }
      try {
        result = fn(tx);
        if (isThenable(result)) {
          throw new KodaError('core.internal', { detail: 'db.write callback must be synchronous' });
        }
        beforeCommit?.(tx);
        conn.exec('COMMIT');
      } catch (error) {
        if (conn.inTransaction) conn.exec('ROLLBACK');
        throw mapDriverError(error);
      }
    } finally {
      inWrite = false;
      inDurable = false;
    }
    const took = observer && from !== undefined ? observer.elapsed() - from : undefined;
    const ms = clock.monotonic() - started;
    if (ms > SLOW_TX_MS) logger.warn('slow write transaction', { ms });
    inHooks++;
    try {
      const lastAt = new Map(hooks.map(({ run }, at) => [run, at]));
      for (const [at, { run, once }] of hooks.entries())
        if (once && later) later.add(run);
        else if (!once || lastAt.get(run) === at) run();
    } finally {
      inHooks--;
    }
    for (const tell of committed) tell();
    // Last, because a strict observer throws and the transaction is committed.
    if (took !== undefined) observer?.transaction(took, durable);
    return result;
  }

  return {
    conn,
    vector: enableVectors(conn),
    write: (fn, later) => write(fn, { later }),
    setBeforeCommit(hook) {
      beforeCommit = hook;
    },
    whenIdle(fn) {
      idle.push(fn);
      runIdle();
    },
    onCommit: (fn) => void committed.push(fn),
    observe(next) {
      observer = next;
    },
    writeDurable<T>(fn: (tx: WriteTx) => T): T {
      conn.pragma('synchronous = FULL');
      try {
        return write(fn, { durable: true });
      } finally {
        conn.pragma('synchronous = NORMAL');
      }
    },
    async writeBatches<R>(
      rows: readonly R[],
      fn: (tx: WriteTx, row: R) => void,
      options: WriteBatchesOptions = {},
    ): Promise<number> {
      const size = options.size ?? 500;
      const budgetMs = options.budgetMs ?? 5;
      let done = 0;
      while (done < rows.length) {
        const started = clock.now();
        write((tx) => {
          let i = 0;
          while (done < rows.length && i < size) {
            fn(tx, rows[done] as R);
            done++;
            i++;
            if (clock.now() - started >= budgetMs && i > 0) break;
          }
        });
        if (done < rows.length) await yieldToLoop();
      }
      return done;
    },
    close() {
      if (conn.open) conn.close();
    },
  };
}
