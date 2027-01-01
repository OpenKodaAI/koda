import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';

/**
 * Package A's side of the covered-row protocol (L03 §5.14) for the rows it owns: `budgets`,
 * `guardrail_state` and the `guardrails.limits.*` / `approvalExpiry.*` settings. The protocol
 * itself (mutex, epoch, anchor, MAC) is package M's; A reaches it through `CoveredWrites` and
 * writes narrowings made while the vault is not `unlocked` to the uncovered overlay
 * `guardrail_narrowings` (L03 §5.14 item 1), which M merges at unlock.
 */

/** One covered row change, as M's `vault.prepareCovered` takes it. */
export interface CoveredChange {
  table: string;
  key: string;
  op: 'insert' | 'update' | 'delete';
  /**
   * The new covered values. Required for `guardrail_state`: M's protocol computes the next state
   * row from them at `prepare` and writes it (with its MAC) when the ticket is applied.
   */
  values?: Readonly<Record<string, unknown>>;
}

/** A ticket from `prepare`: signs each changed row inside the write transaction. */
export interface CoveredTicket {
  /** The row's MAC over its registered covered columns (`values` keyed by column name). */
  sign(table: string, key: string, values: Readonly<Record<string, unknown>>, tx: WriteTx): string;
  /** Commits a ticket whose changes sign no row (deletes only): M's `applyCovered`. */
  apply?(tx: WriteTx): void;
}

/** M: the split write protocol (`prepareCovered` then `rowMac` in the transaction). */
export interface CoveredWrites {
  /** Fails `vault.locked` (or `vault.unavailable`) when nothing can be signed now. */
  prepare(changes: readonly CoveredChange[]): Promise<CoveredTicket>;
}

/** The vault state as A reads it (L03 §4.1). */
export interface VaultGate {
  unlocked(): boolean;
}

export interface Narrowing {
  col: string;
  value: unknown;
  at: number;
  by: string;
}

/** Writes and reads the overlay rows of A's tables (never a covered row). */
export interface Narrowings {
  add(
    tx: WriteTx,
    row: { tbl: string; rowKey: string; col: string; value: unknown; at: number; by: Principal },
  ): void;
  of(tbl: string, rowKey: string): Narrowing[];
  /** Removes the overlay rows of one column (a signed write superseded them). */
  clear(tx: WriteTx, tbl: string, rowKey: string, col?: string): void;
}

export function createNarrowings(db: Db): Narrowings {
  const c = db.conn;
  const insert = c.prepare(
    'insert into guardrail_narrowings (tbl, row_key, col, value, at, by) values (?, ?, ?, ?, ?, ?)',
  );
  const select = c.prepare(
    'select col, value, at, by from guardrail_narrowings where tbl = ? and row_key = ? order by id',
  );
  const clearAll = c.prepare('delete from guardrail_narrowings where tbl = ? and row_key = ?');
  const clearCol = c.prepare(
    'delete from guardrail_narrowings where tbl = ? and row_key = ? and col = ?',
  );
  return {
    add(_tx, row) {
      insert.run(row.tbl, row.rowKey, row.col, JSON.stringify(row.value), row.at, row.by);
    },
    of(tbl, rowKey) {
      const rows = select.all(tbl, rowKey) as {
        col: string;
        value: string;
        at: number;
        by: string;
      }[];
      return rows.map((r) => ({
        col: r.col,
        value: JSON.parse(r.value) as unknown,
        at: r.at,
        by: r.by,
      }));
    },
    clear(_tx, tbl, rowKey, col) {
      if (col === undefined) clearAll.run(tbl, rowKey);
      else clearCol.run(tbl, rowKey, col);
    },
  };
}
