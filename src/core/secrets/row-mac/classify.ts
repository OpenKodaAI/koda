import type Database from 'better-sqlite3';
import type { Buffer } from 'node:buffer';
import type { CoveredRows } from '../covered-rows';
import { canonicalRow, isWider, keyOf, readCoveredRows } from '../covered-rows';
import { UNSIGNED, verifyRow } from './mac';
import { isRevoked, type OverlayRow } from './overlay';
import type { CoveredEntry, ResetCause, Row, RowVersions } from './types';

/**
 * Verification of the covered rows at load (L03 §5.14 "Verification at load", items 2–3): each
 * row is `ok`, or failing with a cause and whether its reset caps every mode at `ask`. Pure: the
 * caller writes the resets.
 */

/** How the rows are judged, from `guardrail_state`'s outcome. */
export type Judgement =
  /** State verified: MAC, `(key, ver)` against `row_versions`. */
  | { mode: 'verified'; versions: RowVersions }
  /** Reset case (sealed state with the anchor's marker): every row is an inserted row. */
  | { mode: 'reset_case' }
  /** Full failure: every row fails. */
  | { mode: 'full_failure'; versions?: RowVersions }
  /** Anchor unreadable: rows checked by MAC only. */
  | { mode: 'mac_only' };

export interface Finding {
  entry: CoveredEntry;
  key: string;
  /** The row as found; `null` for a deleted row (a key in `row_versions` with no row). */
  row: Row | null;
  /** `ok` rows are signed again only when the load rewrites everything. */
  status: 'ok' | 'failing';
  cause?: ResetCause;
  caps?: boolean;
  /** A deleted key that a revocation overlay names: an expected delete, not a failure. */
  expectedDelete?: boolean;
}

function judgeRow(
  entry: CoveredEntry,
  row: Row,
  mac: string,
  judgement: Judgement,
  keyFor: (id: string) => Buffer | undefined,
): Pick<Finding, 'status' | 'cause' | 'caps'> {
  const key = keyOf(entry, row);
  const wider = isWider(entry, row);
  if (judgement.mode === 'full_failure') {
    return { status: 'failing', cause: mac === UNSIGNED ? 'unsigned' : 'anchor', caps: true };
  }
  if (judgement.mode === 'reset_case') {
    // Every row is an inserted row; at or below its default it is reported at `debug` only.
    return { status: 'failing', cause: 'unsigned', caps: wider };
  }
  const ver =
    mac === UNSIGNED ? null : verifyRow(mac, keyFor, entry.table, key, canonicalRow(entry, row));
  if (judgement.mode === 'mac_only') {
    if (ver !== null) return { status: 'ok' };
    return mac === UNSIGNED
      ? { status: 'failing', cause: 'unsigned', caps: wider }
      : { status: 'failing', cause: 'mac_mismatch', caps: true };
  }
  const recorded = judgement.versions[entry.table]?.[key];
  if (mac === UNSIGNED) {
    // Inserted (no recorded version, e.g. at its defaults while locked) caps only when wider.
    return recorded === undefined
      ? { status: 'failing', cause: 'inserted', caps: wider }
      : { status: 'failing', cause: 'unsigned', caps: true };
  }
  if (ver === null) {
    return {
      status: 'failing',
      cause: recorded === undefined ? 'inserted' : 'mac_mismatch',
      caps: true,
    };
  }
  if (recorded === undefined) {
    // A validly signed row whose key is not recorded: written back after its delete (replay).
    return { status: 'failing', cause: 'replayed', caps: wider };
  }
  if (ver !== recorded) return { status: 'failing', cause: 'replayed', caps: true };
  return { status: 'ok' };
}

export function classify(
  conn: Database.Database,
  registry: CoveredRows,
  judgement: Judgement,
  overlay: readonly OverlayRow[],
  keyFor: (id: string) => Buffer | undefined,
): Finding[] {
  const findings: Finding[] = [];
  for (const entry of registry.rowEntries()) {
    const seen = new Set<string>();
    for (const found of readCoveredRows(conn, entry)) {
      const { __mac: mac, ...row } = found;
      const key = keyOf(entry, row);
      seen.add(key);
      findings.push({ entry, key, row, ...judgeRow(entry, row, mac, judgement, keyFor) });
    }
    if (!('versions' in judgement) || !judgement.versions) continue;
    for (const key of Object.keys(judgement.versions[entry.table] ?? {})) {
      if (seen.has(key)) continue;
      const expected = isRevoked(overlay, entry.table, key);
      findings.push({
        entry,
        key,
        row: null,
        status: expected ? 'ok' : 'failing',
        ...(expected ? { expectedDelete: true } : { cause: 'deleted' as const, caps: true }),
      });
    }
  }
  return findings;
}

/**
 * Absence is invisible to a caller iterating the remaining rows. Check the signed key sets at
 * the integrity gate too, including tables whose lost rows can only remove grants. The version
 * map comes from the process and each existence check uses the registered primary key.
 */
export function unexpectedAbsence(
  conn: Database.Database,
  registry: CoveredRows,
  versions: RowVersions,
) {
  return registry.rowEntries().some((entry) => {
    const expected = versions[entry.table];
    if (!expected) return false;
    const column = entry.key[0] ?? 'id';
    return (
      conn
        .prepare(
          `select 1 from json_each(?) expected
        where not exists (select 1 from ${entry.table} t
          where t.${column} = expected.key${entry.where ? ` and (${entry.where})` : ''})
          and not exists (select 1 from guardrail_narrowings
            where tbl = ? and row_key = expected.key and col = '*') limit 1`,
        )
        .get(JSON.stringify(expected), entry.table) !== undefined
    );
  });
}
