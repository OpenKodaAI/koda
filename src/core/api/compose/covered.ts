import type { Principal } from '@koda/contracts/principal';
import type { AgentModelRef, AgentModelRefs } from '../../agents';
import type { WriteTx } from '../../db';
import { KodaError, isKodaError } from '../../kernel';
import {
  canonicalRow,
  derivedSelect,
  keyOf,
  type CoveredChange,
  type CoveredEntry,
  type CoveredRows,
  type VaultInfo,
} from '../../secrets';

/**
 * The one adapter every covered-row owner signs through (L03 §5.14, M3 integration): the
 * canonical bytes of a row always come from its `COVERED_ROWS` entry (M's registry), never from a
 * second column list kept by the owner, so a row written by G, A, P, T, L10 or L26 verifies at the
 * next load exactly as it was signed.
 */
export interface CoveredSigning {
  readonly registry: CoveredRows;
  unlocked(): boolean;
  /**
   * The vault exists and is locked (passphrase). Without any vault (`uninitialized`, `unavailable`,
   * `unreadable`) nothing can be signed or verified: owners write as before M3 and M's load treats
   * the rows when a vault exists (L03 §5.14 "reset case").
   */
  locked(): boolean;
  /** Before setup a fallback selection is authorized for this process only. */
  rememberFallback(modelId: string | null | undefined): void;
  /** Step 1 of the protocol: the ticket `signStored` / `macOf` / `apply` take. */
  prepare(changes: readonly CoveredChange[]): Promise<unknown>;
  /** Commits a ticket that signs no row (deletes only) in the owner's transaction. */
  apply(tx: WriteTx, ticket: unknown): void;
  /** `prepareCovered`, then `fn` in one `db.write`; a stale ticket (`db.conflict`) retries once. */
  write<T>(changes: readonly CoveredChange[], fn: (tx: WriteTx, ticket: unknown) => T): Promise<T>;
  /** Signs the row stored under `key` (written earlier in `tx`) and stores its MAC. */
  signStored(tx: WriteTx, table: string, key: string, ticket: unknown): string;
  /** The MAC of a row given by its values (the row is written by the caller with it). */
  macOf(
    table: string,
    key: string,
    values: Readonly<Record<string, unknown>>,
    tx: WriteTx,
    ticket: unknown,
  ): string;
  /**
   * True when the stored row under `key` carries a valid MAC at the version this process
   * verified at load or signed since (adv-m3 tools #2).
   */
  verifyStored(table: string, key: string): boolean;
  /**
   * The stored row under `key` as decisions may use it (adv-m3 tools #2): verified, else read as
   * its reset; `null` when it grants nothing (revoked, a failing grant). `undefined`: no row.
   */
  effective(table: string, key: string): Row | null | undefined;
  /** Rows verified or signed earlier and deleted since (N9), at their last verified values. */
  missing(table: string): Row[];
  /** The stored row under `key` as found (no verification); `undefined` when there is none. */
  stored(table: string, key: string): Row | undefined;
  /** A narrowing while locked: one overlay row per covered column of `values` (§5.14 item 1). */
  narrowLocked(
    tx: WriteTx,
    table: string,
    key: string,
    values: Readonly<Record<string, unknown>>,
    by: Principal,
  ): void;
  /** The keys removed by an owner and its FK cascades, in the same transaction. */
  remove<T>(
    keys: (conn: WriteTx['conn']) => readonly { table: string; key: string }[],
    by: Principal,
    commit: (tx: WriteTx) => T,
  ): Promise<T>;
}

export type Row = Record<string, string | number | null>;

const asValue = (value: unknown): string | number | null =>
  typeof value === 'string' || typeof value === 'number' ? value : value === null ? null : null;

/**
 * True when the stored consent column of a covered row is 1 as decisions may read it (R102;
 * adv-m3 tools #2): verified at this read, else its reset (consent withheld).
 */
export function consentHolds(
  signing: Pick<CoveredSigning, 'effective'>,
  table: string,
  key: string,
  column: string,
): boolean {
  return signing.effective(table, key)?.[column] === 1;
}

/**
 * The agents' model references with `fallbackAllowCrossing` read through M's verification of the
 * agent row (L10 §2 covered column; adv-m3 tools #2): a consent written to the database after the
 * load is not honoured.
 */
export function verifiedModelRefs(
  refs: AgentModelRefs,
  signing: Pick<CoveredSigning, 'effective'>,
): AgentModelRefs {
  const checked = (ref: AgentModelRef): AgentModelRef =>
    ref.fallbackAllowCrossing
      ? {
          ...ref,
          fallbackAllowCrossing: consentHolds(signing, 'agents', ref.id, 'fallback_allow_crossing'),
        }
      : ref;
  return {
    ...refs,
    get(agentId) {
      const ref = refs.get(agentId);
      return ref === undefined ? undefined : checked(ref);
    },
    referencing: (modelId) => refs.referencing(modelId).map(checked),
  };
}

export function entryOf(registry: CoveredRows, table: string): CoveredEntry {
  const entry = registry.get(table);
  if (!entry) throw new KodaError('core.internal', { detail: `not a covered table: ${table}` });
  return entry;
}

export function createCoveredSigning(deps: {
  db: { conn: WriteTx['conn']; write<T>(fn: (tx: WriteTx) => T): T };
  registry: CoveredRows;
  vault: VaultInfo;
}): CoveredSigning {
  const { registry, vault } = deps;
  let sessionFallback: string | null | undefined;
  const beforeSetup = () => vault.state() === 'uninitialized' || vault.state() === 'unavailable';
  vault.onUnlocked(() => {
    sessionFallback = undefined;
  });
  const macColumn = (entry: CoveredEntry) => entry.macColumn ?? 'mac';
  const keyColumn = (entry: CoveredEntry) => entry.key[0] ?? 'id';
  // Derived covered values (`agents.extra_dirs`) are read with the row (adv-m3 tools #13).
  // Kept for the connection of the Core: an agent is read many times for one look at its folder.
  const reads = new Map<string, ReturnType<WriteTx['conn']['prepare']>>();
  const readRow = (conn: WriteTx['conn'], entry: CoveredEntry, key: string): Row | undefined => {
    let read = conn === deps.db.conn ? reads.get(entry.table) : undefined;
    if (!read) {
      read = conn.prepare(
        `select t.*${derivedSelect(entry)} from ${entry.table} t where t.${keyColumn(entry)} = ?`,
      );
      if (conn === deps.db.conn) reads.set(entry.table, read);
    }
    return read.get(key) as Row | undefined;
  };
  const rowOf = (entry: CoveredEntry, key: string, values: Readonly<Record<string, unknown>>) => {
    const row: Row = { [keyColumn(entry)]: key };
    for (const [column, value] of Object.entries(values)) row[column] = asValue(value);
    return row;
  };

  return {
    registry,
    unlocked: () => vault.state() === 'unlocked',
    locked: () => vault.state() === 'locked',
    rememberFallback(modelId) {
      sessionFallback = beforeSetup() ? modelId : undefined;
    },
    prepare: (changes) => vault.prepareCovered(changes),
    apply: (tx, ticket) => vault.applyCovered(tx, ticket),
    async write(changes, fn) {
      for (let attempt = 0; ; attempt++) {
        const ticket = await vault.prepareCovered(changes);
        try {
          return deps.db.write((tx) => fn(tx, ticket));
        } catch (error) {
          if (attempt === 0 && isKodaError(error) && error.code === 'db.conflict') continue;
          throw error;
        }
      }
    },
    signStored(tx, table, key, ticket) {
      const entry = entryOf(registry, table);
      const row = readRow(tx.conn, entry, key);
      if (!row) throw new KodaError('core.internal', { detail: `covered row missing: ${table}` });
      const mac = vault.rowMac(table, keyOf(entry, row), canonicalRow(entry, row), tx, ticket);
      tx.conn
        .prepare(`update ${table} set ${macColumn(entry)} = ? where ${keyColumn(entry)} = ?`)
        .run(mac, key);
      return mac;
    },
    macOf(table, key, values, tx, ticket) {
      const entry = entryOf(registry, table);
      return vault.rowMac(table, key, canonicalRow(entry, rowOf(entry, key, values)), tx, ticket);
    },
    verifyStored(table, key) {
      const entry = entryOf(registry, table);
      const row = readRow(deps.db.conn, entry, key);
      if (!row) {
        vault.missingCovered(table);
        return false;
      }
      const mac = row[macColumn(entry)];
      if (typeof mac !== 'string' || mac === 'unsigned') return false;
      try {
        return vault.verifyRowMac(table, key, canonicalRow(entry, row), mac);
      } catch {
        return false;
      }
    },
    stored: (table, key) => readRow(deps.db.conn, entryOf(registry, table), key),
    missing: (table) => vault.missingCovered(table),
    effective(table, key) {
      const entry = entryOf(registry, table);
      const row = readRow(deps.db.conn, entry, key);
      if (row === undefined) {
        vault.missingCovered(table);
        return undefined;
      }
      const verified = vault.effectiveCovered(table, row);
      if (
        table === 'model_defaults' &&
        verified &&
        beforeSetup() &&
        sessionFallback !== undefined &&
        sessionFallback === row.fallback_model_id &&
        row.fallback_allow_crossing === 1
      )
        return { ...verified, fallback_allow_crossing: 1 };
      return verified;
    },
    narrowLocked(tx, table, key, values, by) {
      const entry = entryOf(registry, table);
      for (const [column, value] of Object.entries(values)) {
        if (!entry.columns.includes(column)) continue;
        vault.narrowCovered(tx, table, key, column, asValue(value), by);
      }
    },
    async remove(keys, by, commit) {
      if (vault.state() === 'uninitialized') return deps.db.write(commit);
      const changes = keys(deps.db.conn).map((row) => ({ ...row, op: 'delete' as const }));
      if (vault.state() === 'unlocked') {
        try {
          const ticket = await vault.prepareCovered(changes);
          return deps.db.write((tx) => {
            const live = keys(tx.conn);
            if (
              live.length !== changes.length ||
              live.some((row, i) => row.table !== changes[i]?.table || row.key !== changes[i]?.key)
            ) {
              throw new KodaError('db.conflict', {
                detail: 'covered deletion changed during prepare',
              });
            }
            vault.applyCovered(tx, ticket);
            return commit(tx);
          });
        } catch (error) {
          if (
            !isKodaError(error) ||
            (error.code !== 'vault.locked' && error.code !== 'db.conflict')
          )
            throw error;
        }
      }
      // System deletes survive a locked vault or an unavailable anchor. Use the actual set of
      // rows in this transaction, including any FK children changed during the anchor call.
      return deps.db.write((tx) => {
        for (const { table, key } of keys(tx.conn)) vault.revokeCovered(tx, table, key, by);
        return commit(tx);
      });
    },
  };
}
