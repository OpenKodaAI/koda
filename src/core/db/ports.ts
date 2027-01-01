import type { ChangeOp } from '@koda/contracts/rpc';
import type { Principal } from '@koda/contracts/principal';
import type Database from 'better-sqlite3';

/** Interfaces the db module offers to the rest of the Core. */

/** A write transaction in progress on the single writer connection (L02 §5.3). */
export interface WriteTx {
  readonly conn: Database.Database;
  /**
   * Runs after COMMIT (never after a rollback). `once`: a function that was given several times runs
   * one time, where it was given last. Only for a wake-up of who reads from a position of its own,
   * because a job of many transactions runs it once for several of them (R5681).
   */
  afterCommit(fn: () => void, once?: boolean): void;
}

/**
 * Sees how long this connection holds the Core thread (L27 §5.3). `sql` is the text of a statement
 * and never a value: values are parameters.
 */
export interface DbObserver {
  /** Milliseconds with their fraction, since a start that means nothing. */
  elapsed(): number;
  /** One statement, `ok` when it did not throw. The statements of `writeDurable` are left out. */
  statement(sql: string, ms: number, ok: boolean): void;
  /** One write transaction from BEGIN to COMMIT, without its `afterCommit` hooks. */
  transaction(ms: number, durable: boolean): void;
}

export interface Db {
  /** Availability on this connection. Restores and read workers must probe separately. */
  readonly vector: boolean;
  /** The writer connection; use for point reads. Writes go through `write`. */
  readonly conn: Database.Database;
  /**
   * Runs `fn` synchronously inside `BEGIN IMMEDIATE … COMMIT`. `fn` must not be async. With `later`
   * the hooks that are `once` land there after the commit, and the caller has to run them.
   */
  write<T>(fn: (tx: WriteTx) => T, later?: Set<() => void>): T;
  /**
   * One hook run inside every write transaction after `fn` returns, just before COMMIT; a throw
   * rolls the transaction back. The API layer uses it to write the idempotency row in the
   * command's own transaction (L01 §5.10). `undefined` removes it.
   */
  setBeforeCommit(hook: ((tx: WriteTx) => void) | undefined): void;
  /**
   * Runs `fn` once the write transaction in progress has ended, committed or rolled back (after
   * its `afterCommit` hooks), or at once when none is. For a write that must survive the
   * caller's rollback, such as an audit event of a refusal raised inside an owner's transaction.
   * A throw from `fn` is logged, never propagated.
   */
  whenIdle(fn: () => void): void;
  /** `fn` runs after each write that committed, after its hooks. It must not throw. */
  onCommit(fn: () => void): void;
  /** From now on `observer` sees every statement; before, nothing is measured. */
  observe(observer: DbObserver | undefined): void;
  /**
   * `write` with `synchronous=FULL` for this one transaction (L02 §5.3 durability): its commit is
   * on disk when it returns. Only for the unknown-outcome tool calls of L08 §4.1.
   */
  writeDurable<T>(fn: (tx: WriteTx) => T): T;
  /**
   * Bulk writes (L02 §5.3): commits `rows` in batches of `size` (default 500), closing a batch
   * early past `budgetMs` (default 5), and yields to the event loop between batches. Resolves
   * with the number of rows written.
   */
  writeBatches<R>(
    rows: readonly R[],
    fn: (tx: WriteTx, row: R) => void,
    options?: WriteBatchesOptions,
  ): Promise<number>;
  close(): void;
}

export interface WriteBatchesOptions {
  size?: number;
  budgetMs?: number;
}

export interface ChangeEntry {
  /** A collection topic (L01 §5.8), e.g. `settings`, `agents`. */
  topic: string;
  /** `null` = the whole collection. */
  entityId: string | null;
  op: ChangeOp;
}

export interface ChangeRow extends ChangeEntry {
  seq: number;
}

export type FeedRead =
  { type: 'items'; items: ChangeRow[]; cursor: number } | { type: 'resync'; head: number };

/** The global change feed (L01 §5.8). */
export interface ChangeFeed {
  /** Appends rows inside `tx`; returns the seq of the last row. */
  append(tx: WriteTx, entries: readonly ChangeEntry[]): number;
  /** Newest seq ever assigned (0 when none), including pruned rows. */
  head(): number;
  /** Rows with `seq > after`, oldest first, or `resync` when `after` is no longer held. */
  read(after: number, limit?: number): FeedRead;
  /** Deletes rows older than `maxAgeMs`, always keeping the newest `keepNewest`. */
  prune(options?: { maxAgeMs?: number; keepNewest?: number }): number;
}

/** L01 §3.2 command envelope. */
export interface CommandResult<T> {
  value: T;
  changeSeq: number;
}

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Workspace settings rows (L02 §2.2). Keys, schemas and defaults are L26's registry. */
export interface SettingsRepository {
  get(key: string): JsonValue | undefined;
  all(): Record<string, JsonValue>;
  setIn(tx: WriteTx, key: string, value: JsonValue, principal: Principal): number;
  set(key: string, value: JsonValue, principal: Principal): CommandResult<JsonValue>;
  /**
   * Installs the read filter of covered keys (L03 §5.14, adv-m3 tools #2): `get` and `all` pass
   * the stored JSON text of every key it covers through `read`, which returns the value decisions
   * may use (verified, else its reset). Installed once by compose's row-MAC step.
   */
  coverReads?(filter: SettingsReadFilter): void;
}

export interface SettingsReadFilter {
  covers(key: string): boolean;
  /** `raw` is the stored JSON text, `undefined` when the key has no row. */
  read(key: string, raw: string | undefined): JsonValue | undefined;
}

export interface KernelMeta {
  get(key: string): JsonValue | undefined;
  set(tx: WriteTx, key: string, value: JsonValue): void;
}

/** Positions of the durable consumers in the stored events (L18 §2.5). */
export interface EventCursors {
  get(consumer: string): number | undefined;
  set(tx: WriteTx, consumer: string, seq: number): void;
}

export interface DomainEventInput {
  name: string;
  principal: Principal;
  payload?: Record<string, JsonValue>;
  audit?: boolean;
  entityKind?: string;
  entityId?: string;
  /** The run whose call made the change. It names the cause of what the event starts (L18 §5.12). */
  runId?: string;
  /** `host:<hst id>` when the facts come from the log of a host (L24b §5.16). */
  origin?: `host:${string}`;
}

/** Persisted domain events (L02 §2.2 `events`). */
export interface EventStore {
  append(tx: WriteTx, event: DomainEventInput): { id: string; seq: number };
}
