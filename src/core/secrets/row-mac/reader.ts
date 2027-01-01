import type Database from 'better-sqlite3';
import type { Buffer } from 'node:buffer';
import { ToolNameSchema } from '@koda/contracts/entities/tool';
import type { VaultState } from '@koda/contracts/entities/vault';
import { KodaError } from '../../kernel';
import type { Db } from '../../db';
import type { CoveredRows } from '../covered-rows';
import { canonicalRow, keyOf, macColumnOf, narrowerOf, readCoveredRows } from '../covered-rows';
import { narrowRow, resetRow } from './entries/helpers';
import type { Integrity } from './integrity';
import {
  applyOverlay,
  createOverlayLookup,
  isRevoked,
  readOverlay,
  type OverlayRow,
} from './overlay';
import { stateMacValid, readState } from './state';
import type { Trusted } from './trusted';
import type { CoveredEntry, Row } from './types';

// Small batches spend more time encoding keys than they save crossing the SQLite boundary.
const MIN_TOOL_BATCH = 64;

function standardToolEntry(entry: CoveredEntry) {
  return (
    !entry.where &&
    !entry.role &&
    !entry.scopeOf &&
    macColumnOf(entry) === 'mac' &&
    entry.key.length === 1 &&
    entry.key[0] === 'name'
  );
}

/**
 * How the decision cache reads covered rows (L03 §5.14, L09 §5.19 "Locked vault"): every value is
 * the narrower of stored and overlay; a revoked row is absent at once. Until the vault is
 * unlocked and the first load has verified the rows, every `default` row is also narrowed to its
 * default and no grant row applies except an `ask` rule (it can only narrow, guardrails #14).
 * After the load every row is verified again at each read (adv-m3 tools #2): its MAC and its
 * version against what this process verified or signed; a row that fails is read as its reset
 * (narrower of found and default; a grant absent) and the load runs again to reset and report it.
 * Offered to `core/guardrails` (G), which keeps its own never-lowering cache on top.
 */
export interface CoveredReader {
  /** The row as decisions see it, or `null` when it grants nothing now. */
  effective(table: string, row: Row): Row | null;
  /** One synchronous inventory, in input order. A later decision needs a fresh read. */
  effectiveMany?(table: string, rows: readonly Row[]): (Row | null)[];
  /**
   * An absent row of a table whose absent row means its default (`settings`, a target with no
   * `unsandboxed_targets` row): `row` holds the default; only the overlay can narrow it.
   */
  absent(table: string, row: Row): Row | null;
  /**
   * Rows this process verified or signed that are gone or no longer match their scope (round 2 tools
   * N9): a covered row deleted after the load must not widen. Each is the last verified covered
   * values plus its key, only for rows whose presence narrows (`restoresDeleted`); finding any
   * signals unverified (cap at `ask`, re-run the load, which restores and reports them).
   */
  missing(table: string): Row[];
  /** True while every effective mode is capped at `ask` (L09 §5.1, §5.19). */
  capAtAsk(): boolean;
  /** True once grant rows may apply (unlocked and verified). */
  grantsApply(): boolean;
}

export function createCoveredReader(deps: {
  db: Db;
  registry: CoveredRows;
  integrity: Integrity;
  trusted: Trusted;
  keyFor(keyId: string): Buffer | undefined;
  vaultState(): VaultState;
  /** A row failed verification after the load: run the load again (debounced by the caller). */
  onUnverified(): void;
  /** A failed verification is waiting for the load that resets and reports it: cap at `ask`. */
  suspect(): boolean;
}): CoveredReader {
  const loaded = () => deps.vaultState() === 'unlocked' && deps.integrity.status() !== 'pending';

  const overlayFor = createOverlayLookup(deps.db.conn);
  // Owners register entries after reader construction. Keep only the compiled query per entry.
  const macQueries = new Map<CoveredEntry, Database.Statement<[string]>>();

  function storedMac(entry: CoveredEntry, key: string): string | undefined {
    let query = macQueries.get(entry);
    if (!query) {
      const keyColumn = entry.key[0] ?? 'id';
      query = deps.db.conn
        .prepare<[string]>(
          `select ${macColumnOf(entry)} from ${entry.table} where ${keyColumn} = ?${
            entry.where ? ` and (${entry.where})` : ''
          }`,
        )
        .pluck();
      macQueries.set(entry, query);
    }
    const mac = query.get(key);
    return typeof mac === 'string' ? mac : undefined;
  }

  /** True when this process verified or signed a row under `key` (it should exist). */
  function recorded(entry: CoveredEntry, key: string): boolean {
    if (!loaded() || entry.role === 'state') return false;
    const snap = deps.trusted.get();
    return snap?.mode === 'versions' && snap.versions[entry.table]?.[key] !== undefined;
  }

  /** `guardrail_state`: the narrower of the stored row and what this process verified last. */
  function stateRow(entry: CoveredEntry, narrowed: Row): Row {
    const snap = deps.trusted.get();
    if (snap?.mode === 'versions') {
      const out: Row = { ...narrowed };
      for (const column of entry.columns) {
        const known = (snap.state as unknown as Row)[column] ?? null;
        out[column] = narrowerOf(entry, '1', column, narrowed[column] ?? null, known);
      }
      return out;
    }
    return stateMacValid(readState(deps.db.conn), deps.keyFor)
      ? narrowed
      : (entry.sanitize(narrowed).row ?? narrowed);
  }

  function missingCandidates(entry: CoveredEntry, keys: string[]) {
    // Unscoped defaults need only key presence here. The owner verifies each row at use.
    if (entry.kind === 'default' && !entry.scopeOf) {
      const filter = entry.where ? ` where ${entry.where}` : '';
      const stored = deps.db.conn
        .prepare(`select t.${entry.key[0]} from ${entry.table} t${filter}`)
        .pluck()
        .all();
      const present = new Set(stored.map((key) => String(key ?? '')));
      return { keys: keys.filter((key) => !present.has(key)), rows: undefined };
    }
    const rows = new Map(readCoveredRows(deps.db.conn, entry).map((r) => [keyOf(entry, r), r]));
    return { keys, rows };
  }

  function priorRestriction(entry: CoveredEntry, key: string): Row | undefined {
    const known = deps.trusted.known(entry.table, key);
    if (!known) return undefined;
    const row: Row = { ...known, [entry.key[0] ?? 'id']: key };
    const restrictive = entry.restoresDeleted?.(row) ?? entry.kind === 'default';
    return restrictive ? row : undefined;
  }

  /** A matcher, status or scope change can hide a restriction from the owner's SQL filter. */
  function stillApplies(
    entry: CoveredEntry,
    key: string,
    found: (Row & { __mac: string }) | undefined,
    prior: Row | undefined,
  ) {
    if (!found) return false;
    if (!prior) return true;
    if (entry.scopeOf && entry.scopeOf(found) !== entry.scopeOf(prior)) return false;
    return (
      entry.kind !== 'grant' ||
      deps.trusted.verify(entry.table, key, canonicalRow(entry, found), found.__mac, deps.keyFor)
    );
  }

  function effective(
    table: string,
    row: Row,
    overlay?: Map<string, OverlayRow[]>,
    signature?: unknown,
  ): Row | null {
    const entry = deps.registry.get(table);
    if (!entry) return row;
    const key = keyOf(entry, row);
    const restrictions = overlay ? (overlay.get(key) ?? []) : overlayFor(table, key);
    const narrowed = applyOverlay(deps.registry, restrictions, table, key, row);
    if (narrowed === null) return null;
    const reset = () => resetRow(entry, narrowed, deps.trusted.known(table, key)).row;
    if (!loaded()) return reset();
    if (entry.role === 'state') return stateRow(entry, narrowed);
    const mac = signature === undefined ? storedMac(entry, key) : signature;
    // The caller's covered values must be exactly the ones signed at the recorded version.
    const canonical = canonicalRow(entry, row);
    if (typeof mac === 'string' && deps.trusted.verify(table, key, canonical, mac, deps.keyFor)) {
      return narrowed;
    }
    deps.onUnverified();
    return reset();
  }

  let signatureQuery: Database.Statement<[string]> | undefined;
  function toolSignatures(table: string, rows: readonly Row[]) {
    if (table !== 'tool_definitions' || rows.length < MIN_TOOL_BATCH || !loaded()) return;
    const entry = deps.registry.get(table);
    if (!entry || !standardToolEntry(entry)) return;
    const keys = rows.map((row) => row.name);
    if (!keys.every((key) => ToolNameSchema.safeParse(key).success)) return;
    // One position per request, including duplicates and absent names.
    signatureQuery ??= deps.db.conn
      .prepare<[string]>(
        `SELECT d.mac FROM json_each(?) AS requested
       LEFT JOIN tool_definitions AS d ON d.name=requested.value
       ORDER BY requested.key`,
      )
      .pluck();
    const signatures = signatureQuery.all(JSON.stringify(keys));
    if (signatures.length !== rows.length) throw new KodaError('core.internal');
    return signatures;
  }

  const batch = deps.db.conn.transaction((table: string, rows: readonly Row[]) => {
    const overlay = new Map<string, OverlayRow[]>();
    for (const item of readOverlay(deps.db.conn)) {
      if (item.tbl !== table) continue;
      const existing = overlay.get(item.row_key);
      if (existing) existing.push(item);
      else overlay.set(item.row_key, [item]);
    }
    const signatures = overlay.size ? undefined : toolSignatures(table, rows);
    return rows.map((row, i) => effective(table, row, overlay, signatures?.[i]));
  });

  return {
    effective: (table, row) => effective(table, row),
    // Read getters before opening the snapshot. No caller code belongs in the transaction.
    effectiveMany: (table, rows) =>
      batch(
        table,
        rows.map((row) => ({ ...row })),
      ),
    absent(table, row) {
      const entry = deps.registry.get(table);
      if (!entry) return row;
      const key = keyOf(entry, row);
      const overlay = overlayFor(table, key);
      const narrowed = applyOverlay(deps.registry, overlay, table, key, row);
      // A row this process verified or signed and that is gone now was deleted after the load
      // (N9): read as the narrower of the default and its last verified values, and reload.
      if (narrowed === null || !recorded(entry, key) || isRevoked(overlay, table, key)) {
        return narrowed;
      }
      deps.onUnverified();
      const known = deps.trusted.known(table, key);
      if (known === undefined) return narrowed;
      return narrowRow(entry, { ...narrowed, ...known }, narrowed);
    },
    missing(table) {
      const entry = deps.registry.get(table);
      const snap = deps.trusted.get();
      if (!entry || !loaded() || snap?.mode !== 'versions') return [];
      const overlay = readOverlay(deps.db.conn);
      const out: Row[] = [];
      const { keys, rows } = missingCandidates(entry, Object.keys(snap.versions[table] ?? {}));
      for (const key of keys) {
        if (isRevoked(overlay, table, key)) continue;
        const prior = priorRestriction(entry, key);
        if (stillApplies(entry, key, rows?.get(key), prior)) continue;
        deps.onUnverified();
        if (prior) out.push(applyOverlay(deps.registry, overlay, table, key, prior) ?? prior);
      }
      return out;
    },
    capAtAsk: () => deps.integrity.capped() || deps.suspect(),
    grantsApply: loaded,
  };
}
