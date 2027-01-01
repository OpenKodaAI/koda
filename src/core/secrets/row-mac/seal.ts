import type Database from 'better-sqlite3';
import type { CoveredRows } from '../covered-rows';
import { keyOf, readCoveredRows } from '../covered-rows';
import { clearAnchorValue, writeMetaAnchor } from './anchor';
import { applyOverlay, readOverlay } from './overlay';
import { RESETS_META_KEY, UNCONFIRMED_META_KEY, writeMeta } from './report';
import { deleteCovered, markUnsigned, updateCovered } from './sql';
import { STATE_TABLE, readState, stateHash, writeState } from './state';
import type { CoveredEntry, Row, StateRow } from './types';

/**
 * The sealing step (L03 §5.14 "Sealing step"; seed, import, foreign restore, vault reset and the
 * one-time legacy seal of R104). The only path that writes covered rows without signing them:
 * the registry reset actions are applied (after folding the overlay, which can only narrow),
 * every covered row is marked `unsigned`, `guardrail_state` becomes `unsigned` with `epoch = 0`
 * and `row_versions = {}`, the overlay is emptied, and the anchor carries the `reset` marker for
 * the current `data.epoch`. The first unlock then signs the rows (the reset case, no cap).
 */

export const SEAL_MARKER_KEY = 'guardrail.legacySealDone';

export interface SealedRow {
  table: string;
  key: string;
  action: 'reset_to_default' | 'removed' | 'kept_narrower';
}

function hasTable(conn: Database.Database, name: string): boolean {
  return (
    conn.prepare("select 1 from sqlite_schema where type = 'table' and name = ?").get(name) !==
    undefined
  );
}

/** True when the connection's schema has every table the seal touches (M3 or later). */
export function sealable(conn: Database.Database, registry: CoveredRows): boolean {
  return (
    hasTable(conn, 'guardrail_narrowings') &&
    registry.entries().every((e) => hasTable(conn, e.table))
  );
}

/** The `guardrail_state` a seal writes: the kill switch stays engaged if found engaged. */
export function sealedState(conn: Database.Database, registry: CoveredRows): StateRow {
  const found = readState(conn);
  const entry = registry.get(STATE_TABLE);
  const overlayRow = entry
    ? applyOverlay(registry, readOverlay(conn), STATE_TABLE, '1', found as unknown as Row)
    : null;
  const engaged = found.kill_engaged === 1 || overlayRow?.kill_engaged === 1;
  return {
    kill_engaged: engaged ? 1 : 0,
    engaged_at: engaged
      ? (found.engaged_at ?? (overlayRow?.engaged_at as number | null) ?? 0)
      : null,
    engaged_by: engaged
      ? (found.engaged_by ?? (overlayRow?.engaged_by as string | null) ?? 'system')
      : null,
    epoch: 0,
    row_versions: {},
    review_pending: 0,
    mac: 'unsigned',
  };
}

function sealEntry(
  conn: Database.Database,
  registry: CoveredRows,
  entry: CoveredEntry,
  overlay: ReturnType<typeof readOverlay>,
) {
  const sealed: SealedRow[] = [];
  for (const found of readCoveredRows(conn, entry)) {
    const { __mac: _mac, ...row } = found;
    const key = keyOf(entry, row);
    const narrowed = applyOverlay(registry, overlay, entry.table, key, row);
    const reset =
      narrowed === null ? { action: 'removed' as const, row: null } : entry.sanitize(narrowed);
    if (reset.row === null) {
      deleteCovered(conn, entry, key);
    } else {
      updateCovered(conn, entry, key, reset.row, 'unsigned');
    }
    if (reset.action !== 'kept_narrower')
      sealed.push({ table: entry.table, key, action: reset.action });
  }
  markUnsigned(conn, entry);
  return sealed;
}

/**
 * Applies the seal on `conn` inside the caller's transaction. Returns the sealed state's hash and
 * the rows the reset actions changed. With `anchor: 'meta'` the clear `kernel_meta` anchor is
 * written in the same transaction; with `'external'` the caller writes it (macOS bridge).
 */
export function sealCovered(
  conn: Database.Database,
  registry: CoveredRows,
  options: { dataEpoch: string; anchor: 'meta' | 'external'; at: number },
): { stateHash: string; sealed: SealedRow[] } {
  const state = sealedState(conn, registry);
  const overlay = readOverlay(conn);
  const sealed = registry.rowEntries().flatMap((e) => sealEntry(conn, registry, e, overlay));
  writeState(conn, state);
  conn.prepare('delete from guardrail_narrowings').run();
  const hash = stateHash(state);
  if (options.anchor === 'meta') {
    writeMetaAnchor(
      conn,
      clearAnchorValue({ v: 1, epoch: 0, stateHash: hash, reset: options.dataEpoch }),
    );
  }
  writeMeta(conn, RESETS_META_KEY, undefined, options.at);
  writeMeta(conn, UNCONFIRMED_META_KEY, undefined, options.at);
  writeMeta(conn, SEAL_MARKER_KEY, true, options.at);
  return { stateHash: hash, sealed };
}

/** The `data.epoch` stored on `conn` (minted at the boot record, a restore or an import). */
export function dataEpochOf(conn: Database.Database): string | undefined {
  const raw = conn.prepare("select value from kernel_meta where key = 'data.epoch'").pluck().get();
  if (typeof raw !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}
