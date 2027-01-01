/**
 * The addon of better-sqlite3, made of the SQLite that Node has inside (R5285). The `portable`
 * bundle has no native module, so the JavaScript of better-sqlite3 gets this in its place. It has
 * what the Core uses. The rest says that it is not there.
 */
import { existsSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { nameOf } from './codes.ts';
import { NativeStatement } from './statement.ts';
import { fromSql, resultOf } from './values.ts';

type SqliteError = new (message: string, code: string) => Error;
let SqliteErrorClass: SqliteError = class extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
};
const BUSY = 'This database connection is busy executing a query';
const missing = (name: string) => () => {
  throw new Error(`The portable Core has no ${name}().`);
};

export class NativeDatabase {
  readonly memory: boolean;
  readonly readonly: boolean;
  readonly name: string;
  readonly inner: DatabaseSync;
  /** Rows as BigInt, unless a statement says otherwise. */
  safe = false;
  iterators = 0;
  #busy = false;
  #changes: StatementSync | undefined;

  constructor(
    filename: string,
    name: string,
    memory: boolean,
    readonly: boolean,
    mustExist: boolean,
    timeout: number,
    logger: unknown,
    buffer: Uint8Array | null,
    descriptor: number | null,
  ) {
    if (logger !== null || descriptor !== null) missing('verbose, fd')();
    // `node:sqlite` would make the file, and then find no table in it.
    if (!memory && (mustExist || readonly) && !existsSync(filename))
      throw new SqliteErrorClass('unable to open database file', 'SQLITE_CANTOPEN');
    this.memory = memory;
    this.readonly = readonly;
    this.name = name;
    const readOnly = readonly && !buffer;
    const options = { readOnly, timeout, allowExtension: true, defensive: true };
    this.inner = this.run(() => new DatabaseSync(memory ? ':memory:' : filename, options));
    if (buffer) this.run(() => this.inner.deserialize(buffer));
    if (buffer && readonly) this.inner.exec('PRAGMA query_only = 1');
  }

  get open(): boolean {
    return this.inner.isOpen;
  }

  get inTransaction(): boolean {
    return this.open && this.inner.isTransaction;
  }

  /** One call of SQLite: nothing else may use the connection, and an error gets its old form. */
  run<T>(call: () => T): T {
    const before = this.#busy;
    this.#busy = true;
    try {
      return call();
    } catch (error) {
      const { code, errcode, message } = error as Error & { code?: string; errcode?: number };
      if (code !== 'ERR_SQLITE_ERROR' || errcode === undefined) throw error;
      throw new SqliteErrorClass(message, nameOf(errcode));
    } finally {
      this.#busy = before;
    }
  }

  requireIdle(): void {
    if (!this.open) throw new TypeError('The database connection is not open');
    if (this.#busy) throw new TypeError(BUSY);
  }

  requireNoIterators(): void {
    if (this.iterators > 0) throw new TypeError(BUSY);
  }

  totalChanges(): number {
    this.#changes ??= this.inner.prepare('SELECT total_changes() AS n');
    return Number(this.#changes.get()?.['n']);
  }

  prepare(source: string, database: object, pragma: boolean): NativeStatement {
    if (typeof source !== 'string') throw new TypeError('Expected first argument to be a string');
    this.requireIdle();
    if (pragma) this.requireNoIterators();
    return new NativeStatement(this, source, database, pragma);
  }

  exec(source: string): void {
    if (typeof source !== 'string') throw new TypeError('Expected first argument to be a string');
    this.requireIdle();
    this.requireNoIterators();
    this.run(() => this.inner.exec(source));
  }

  serialize(attached: string): Buffer {
    this.requireIdle();
    this.requireNoIterators();
    const { buffer, byteOffset, byteLength } = this.run(() => this.inner.serialize(attached));
    return Buffer.from(buffer, byteOffset, byteLength);
  }

  function(
    call: (...args: unknown[]) => unknown,
    name: string,
    count: number,
    safe: number,
    deterministic: boolean,
    directOnly: boolean,
  ): void {
    this.requireIdle();
    this.requireNoIterators();
    const big = safe === 2 ? this.safe : safe === 1;
    const wrapped = (...args: Parameters<typeof fromSql>[0][]) =>
      resultOf(name, call(...args.map((arg) => fromSql(arg, big))));
    // SQLite asks for the number of arguments, and `node:sqlite` takes it from the function.
    if (count >= 0) Object.defineProperty(wrapped, 'length', { value: count });
    const options = { useBigIntArguments: true, varargs: count < 0, deterministic, directOnly };
    this.run(() => this.inner.function(name, options, wrapped));
  }

  loadExtension(path: string, entry?: string): void {
    this.requireIdle();
    this.requireNoIterators();
    if (entry !== undefined) missing('loadExtension with an entry point')();
    this.run(() => this.inner.loadExtension(path));
  }

  close(): void {
    if (!this.open) return;
    if (this.#busy) throw new TypeError(BUSY);
    this.requireNoIterators();
    this.inner.close();
  }

  defaultSafeIntegers(use = true): void {
    this.requireIdle();
    this.safe = use;
  }

  backup = missing('backup');
  aggregate = missing('aggregate');
  table = missing('table');
  unsafeMode = missing('unsafeMode');
}

export const addon = {
  Database: NativeDatabase,
  initialize(given: SqliteError): void {
    SqliteErrorClass = given;
  },
};
