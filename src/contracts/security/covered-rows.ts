/**
 * Types of the covered-row registry (L03 §5.14, core4#3). Types only: the registry itself,
 * `COVERED_ROWS`, is assembled in `core/secrets/covered-rows.ts` from every owner's registration
 * (wired in `core/api/compose/`). Package M implements it; owners (L08, L09, L10, L16, L26) register.
 */

/** `default`: every covered column has a compiled-in default. `grant`: the row grants by existing. */
export type CoveredKind = 'default' | 'grant';

/** A covered column value as it is canonicalised for the MAC (L03 §5.14). */
export type CoveredValue = string | number | null;

/** What the reset of a failing or unsigned row did (L03 §5.14 table; `row_mac.invalid` `action`). */
export type CoveredResetAction = 'reset_to_default' | 'removed' | 'kept_narrower';

/**
 * One owner's entry (`{ table, owner, key, columns, kind, defaults, narrower, sanitize }`).
 * `R` is the owner's row shape as read from the table.
 */
export interface CoveredEntryShape<
  R extends Record<string, CoveredValue> = Record<string, CoveredValue>,
> {
  /** SQL table name; for `settings` the entry covers the rows `guardrails.*` only. */
  table: string;
  /** The L-doc section that owns the table (`L09 §2.1`). */
  owner: string;
  /** The row key: the column(s) whose bytes enter the MAC as `key bytes`. */
  key: readonly string[];
  /** Covered columns, in canonical order. */
  columns: readonly (keyof R & string)[];
  kind: CoveredKind;
  /** Compiled defaults per covered column; required for `kind = 'default'`. */
  defaults?: Readonly<Partial<R>>;
  /** The value that allows less of two values of `column` (owner-defined order). */
  narrower(column: keyof R & string, a: CoveredValue, b: CoveredValue): CoveredValue;
  /** The reset applied by sealing, import, foreign restore, vault reset and failed verification. */
  sanitize(found: R): { action: CoveredResetAction; row: R | null };
}
