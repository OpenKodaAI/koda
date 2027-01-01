import type Database from 'better-sqlite3';
import type {
  CoveredEntryShape,
  CoveredResetAction,
  CoveredValue,
} from '@koda/contracts/security/covered-rows';

/**
 * Internal shapes of the row MAC (L03 §5.14). The registry entry extends the contract's
 * `CoveredEntryShape` with what the Core needs to read and rewrite rows generically: a row filter
 * (`settings` covers `guardrails.*` only), the MAC column name (`agents.perm_mac`), per-row
 * defaults (`budgets` per scope, `unsandboxed_targets` per target, settings per key) and the
 * rows a `default` table holds as seeded rows.
 */

export type { CoveredValue, CoveredResetAction };

/** A covered row as read: key column, covered columns and any context columns. */
export type Row = Record<string, CoveredValue>;

export interface CoveredEntry extends CoveredEntryShape<Row> {
  /** SQL condition (no `WHERE`) that selects the covered rows; absent = every row. */
  where?: string;
  /** Columns read with the row for `sanitize` and `defaultFor`, never MAC'd. */
  context?: readonly string[];
  /** The column that holds the MAC; `mac` unless named (`agents`: `perm_mac`). */
  macColumn?: string;
  /** Compiled defaults of one row (`default` kind): per scope, per target or per key. */
  defaultFor?(row: Row): Row;
  /** `narrower` when the order depends on the row key (`settings`: per registry key). */
  narrowerAt?(key: string, column: string, a: CoveredValue, b: CoveredValue): CoveredValue;
  /**
   * Full insertable rows a `default` table holds as seeded rows (`budgets`): a seeded row found
   * deleted is re-created at its default (L03 §5.14 item 2).
   */
  seeded?(): readonly Row[];
  /**
   * An absent row is the default (`unsandboxed_targets`): a narrowing of an absent key is merged
   * as a new row holding the narrowed default.
   */
  absentIsDefault?: boolean;
  /**
   * A row verified or signed and then deleted outside a covered write (adv-m3 round 2 tools N9):
   * true when its presence narrows (a `default` row unless said otherwise; an `ask` rule), so
   * readers keep reading its last verified values until the load restores it.
   */
  restoresDeleted?(row: Row): boolean;
  /**
   * The full insertable row the load restores a deleted row as (its last verified covered values
   * plus the key are in `known`); `null` or absent: the load only reports it.
   */
  restoreRow?(conn: Database.Database, known: Row): Row | null;
  /** A second uniqueness constraint whose scope must stay with the verified key (`budgets`). */
  scopeOf?(row: Row): string;
  /** Whether a proposed overlay value belongs to the column's domain for this row. */
  acceptsOverlay?(row: Row, column: string, value: CoveredValue): boolean;
  /** `guardrail_state`: holds the epoch and `row_versions`; verified first, never in them. */
  role?: 'state';
  /**
   * Covered values that live in another table (`agents.extra_dirs` = the agent's
   * `agent_extra_dirs` rows; adv-m3 tools #13): read with the row through `select` (a SQL
   * expression over the covered table's row) and written back by `write` (a reset, a merge).
   */
  derived?: Readonly<Record<string, DerivedColumn>>;
}

export interface DerivedColumn {
  /** A scalar SQL expression evaluated per row of the covered table (named `t`). */
  select: string;
  write(conn: Database.Database, key: string, value: CoveredValue): void;
}

/** `row_versions`: per covered table, `{ key: ver }` of every live signed row. */
export type RowVersions = Record<string, Record<string, number>>;

/** The one `guardrail_state` row (L09 §2.4). */
export interface StateRow {
  kill_engaged: number;
  engaged_at: number | null;
  engaged_by: string | null;
  epoch: number;
  row_versions: RowVersions;
  review_pending: number;
  mac: string;
}

/** The anchor kept outside the rows (L03 §5.14 "Freshness"). */
export interface Anchor {
  v: 1;
  epoch: number;
  stateHash: string;
  /** The `data.epoch` of a sealing step (seed, import, restore, vault reset, legacy seal). */
  reset?: string;
  pending?: { epoch: number; stateHash: string; reset?: string };
}

export type AnchorRead =
  { status: 'ok'; anchor: Anchor } | { status: 'missing' } | { status: 'unreadable' };

/** Why a covered row was reset (`row_mac.invalid.cause`, contract enum). */
export type ResetCause =
  | 'mac_mismatch'
  | 'missing_row'
  | 'version_rollback'
  | 'unsigned'
  | 'anchor'
  | 'inserted'
  | 'deleted'
  | 'replayed';

/** One row the load (or the review) found failing and reset. */
export interface ResetRecord {
  table: string;
  key: string;
  cause: ResetCause;
  action: CoveredResetAction;
  /** Covered values as found (redacted summary, L03 §5.14 item 3). */
  found: Row;
  /** False for an inserted row at or below its default: `debug` report only, no cap. */
  caps: boolean;
}

/** The changes a covered write announces to `prepareCovered` (L03 §3.1). */
export interface CoveredChangeInput {
  table: string;
  key: string;
  op: 'insert' | 'update' | 'delete';
  values?: Record<string, unknown>;
}
