import { serialize } from 'node:v8';
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import type * as z from 'zod';
import { MAPPED, READER_PRAGMAS, UNMAPPED } from './pragmas.ts';

/**
 * The part of the reader pool that runs in a reader thread (L02 §5.3). A module registers its
 * reads in `core/<module>/reads.ts`. In development and in tests Node loads those files without a
 * bundler, so they import values only from packages and from relative paths that end in `.ts`.
 */

/** One message to the Core stays below this. A read that can return more is a stream. */
export const MAX_READ_BYTES = 8 * 1024 * 1024;

export interface ReadContext {
  /** Read-only. The whole read sees one snapshot of the database. */
  readonly conn: Database.Database;
  /**
   * Throws once the caller gave up or the deadline passed. Call it between statements. A single
   * long scan calls the SQL function instead, once in many rows:
   * `case when rowid % 4096 = 0 then check_read() else 1 end`.
   */
  check(): void;
}

export interface ReadDefinition<I, O> {
  /** `<module>.<read>`, unique in the process. */
  readonly name: string;
  readonly input: z.ZodType<I>;
  /**
   * `false`: the read has no transaction around it, because SQLite refuses `VACUUM INTO` in one. Such
   * a read is one statement, which has a snapshot of its own.
   */
  readonly snapshot?: false;
  /** It reads every page, so the file is not mapped meanwhile (R5517). */
  readonly wholeFile?: true;
  run(ctx: ReadContext, input: I): O;
}

/** A read that answers in pages. The next page is read when the consumer asks for it. */
export interface StreamDefinition<I, P> {
  readonly name: string;
  readonly input: z.ZodType<I>;
  pages(ctx: ReadContext, input: I): Iterable<P>;
}

/**
 * What a read throws for a catalogued error. A damaged page becomes `db.corrupt`, and any other error
 * `core.internal`.
 */
export class ReadFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function codeOf(error: unknown): string {
  if (error instanceof ReadFailure) return error.code;
  const { code } = (error ?? {}) as { code?: unknown };
  return /^SQLITE_(?:CORRUPT|NOTADB)/.test(String(code)) ? 'db.corrupt' : 'core.internal';
}

/** The reads of this module, under the file name that the entry of the threads may import. */
export { DB_READS } from './backup-read.ts';

type AnyDefinition = {
  readonly name: string;
  readonly input: z.ZodType;
  readonly snapshot?: false;
  readonly wholeFile?: true;
  // The registry holds definitions of every input type; `input` parses before either is called.
  run?(ctx: ReadContext, input: never): unknown;
  pages?(ctx: ReadContext, input: never): Iterable<unknown>;
};

export type ReaderRequest =
  | { type: 'run'; id: number; name: string; input: unknown }
  | { type: 'next' | 'end'; id: number }
  | { type: 'stop' };

export type ReaderReply =
  | { id: number; ok: true; value?: Uint8Array; done: boolean; ms: number }
  | { id: number; ok: false; code: string; detail: string };

export interface ReaderInit {
  file: string;
  /** Holds the id of the newest job the Core gave up. */
  cancelled: SharedArrayBuffer;
}

function openReader(file: string): Database.Database {
  const conn = new Database(file, { readonly: true, fileMustExist: true });
  for (const pragma of READER_PRAGMAS) conn.pragma(pragma);
  return conn;
}

/** Serves `definitions` to the pool that started this thread. */
export function serveReads(definitions: readonly AnyDefinition[]): void {
  const port = parentPort;
  if (!port) throw new Error('serveReads runs in a reader thread');
  const init = workerData as ReaderInit;
  const cancelled = new Int32Array(init.cancelled);
  const conn = openReader(init.file);
  const registry = new Map(definitions.map((definition) => [definition.name, definition]));
  let active: { id: number; pages: Iterator<unknown> } | undefined;
  let current = 0;
  let mapped = true;

  const check = () => {
    if (Atomics.load(cancelled, 0) >= current) throw new ReadFailure('rpc.cancelled');
  };
  conn.function('check_read', { deterministic: false }, () => {
    check();
    return 1;
  });

  function map(on: boolean): void {
    if (mapped !== on) conn.pragma(on ? MAPPED : UNMAPPED);
    mapped = on;
  }

  /** Leaves the connection free. An open cursor would refuse the rollback and the next read. */
  function finish(): void {
    const left = active;
    active = undefined;
    left?.pages.return?.();
    if (conn.inTransaction) conn.exec('ROLLBACK');
    map(true);
  }

  function answer(id: number, produce: () => { value?: unknown; done: boolean }): void {
    const started = performance.now();
    let reply: ReaderReply;
    try {
      const { value, done } = produce();
      if (done) finish();
      const bytes = value === undefined ? undefined : serialize(value);
      if (bytes && bytes.byteLength > MAX_READ_BYTES) throw new Error('read result too large');
      const ms = performance.now() - started;
      reply = { id, ok: true, done, ms, ...(bytes ? { value: bytes } : {}) };
    } catch (error) {
      finish();
      reply = {
        id,
        ok: false,
        code: codeOf(error),
        detail: error instanceof Error ? error.message : 'unknown',
      };
    }
    port?.postMessage(reply);
  }

  function run(id: number, name: string, input: unknown): void {
    current = id;
    answer(id, () => {
      const definition = registry.get(name);
      if (!definition) throw new Error(`unknown read ${name}`);
      const parsed = definition.input.parse(input) as never;
      check();
      map(!definition.wholeFile);
      if (definition.snapshot !== false) conn.exec('BEGIN');
      const ctx = { conn, check };
      if (definition.run) return { value: definition.run(ctx, parsed), done: true };
      if (!definition.pages) throw new Error(`read ${name} has no body`);
      active = { id, pages: definition.pages(ctx, parsed)[Symbol.iterator]() };
      return page(active.pages);
    });
  }

  function page(pages: Iterator<unknown>): { value?: unknown; done: boolean } {
    check();
    const next = pages.next();
    return next.done ? { done: true } : { value: next.value, done: false };
  }

  port.on('message', (message: ReaderRequest) => {
    if (message.type === 'stop') {
      active?.pages.return?.();
      conn.close();
      port.close();
      return;
    }
    if (message.type === 'run') return run(message.id, message.name, message.input);
    if (active?.id !== message.id) return;
    const { pages } = active;
    answer(message.id, () => (message.type === 'next' ? page(pages) : { done: true }));
  });
}
