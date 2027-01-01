import Database from 'better-sqlite3';
import type { Buffer } from 'node:buffer';
import {
  canonicalRow,
  defaultOf,
  isWider,
  keyOf,
  narrowerOf,
  readCoveredRows,
  type CoveredRows,
} from '../covered-rows';
import type { RestoredGrant } from '../ports';
import { classify } from './classify';
import { parseMac, rowMacKey, sha256Hex, signRow } from './mac';
import { applyOverlay, readOverlay } from './overlay';
import { RESETS_META_KEY, UNCONFIRMED_META_KEY, writeMeta } from './report';
import { describeGrant } from './same-machine-label';
import { SEAL_MARKER_KEY, sealable } from './seal';
import { deleteCovered, updateCovered } from './sql';
import {
  STATE_KEY,
  STATE_TABLE,
  readState,
  signState,
  stateHash,
  stateMacValid,
  writeState,
} from './state';
import type { CoveredEntry, Row, RowVersions, StateRow } from './types';

/**
 * The same-machine branch of a restore (L03 §5.14 lifecycle, AC 39). It is taken only when the
 * covered rows here are verified and every covered row of the backup verifies under the key that
 * signs now. The person sees what the backup allows and this database does not, and on Yes every
 * covered row of the backup is signed again with a version that is newer than both databases.
 */

const { SqliteError } = Database;
type Conn = Database.Database;
export interface SigningKey {
  id: string;
  key: Buffer;
}

/** The covered rows as decisions read them: with the narrowings that wait for a merge. */
function effectiveRows(conn: Conn, registry: CoveredRows, entry: CoveredEntry): Map<string, Row> {
  const overlay = readOverlay(conn);
  const rows = new Map<string, Row>();
  for (const { __mac: _mac, ...found } of readCoveredRows(conn, entry)) {
    const key = keyOf(entry, found);
    const row = applyOverlay(registry, overlay, entry.table, key, found);
    if (row !== null) rows.set(key, row);
  }
  return rows;
}

function effectiveState(conn: Conn, registry: CoveredRows): StateRow {
  const found = readState(conn);
  const row = applyOverlay(registry, readOverlay(conn), STATE_TABLE, STATE_KEY, {
    ...found,
    row_versions: null,
  });
  return { ...found, ...row, row_versions: found.row_versions };
}

/** True when `conn` holds a verified state and only rows that verify, all under `signing`. */
function verifiesUnder(conn: Conn, registry: CoveredRows, signing: SigningKey): boolean {
  if (!sealable(conn, registry)) return false;
  try {
    return everyRowVerifies(conn, registry, signing);
  } catch (error) {
    // A backup from before a covered column cannot be read with the columns of today.
    if (error instanceof SqliteError) return false;
    throw error;
  }
}

function everyRowVerifies(conn: Conn, registry: CoveredRows, signing: SigningKey): boolean {
  const active = conn
    .prepare("select id from vault_keys where status = 'active'")
    .pluck()
    .get() as unknown;
  const state = readState(conn);
  const keyFor = (id: string) => (id === signing.id ? signing.key : undefined);
  if (active !== signing.id || parseMac(state.mac)?.keyId !== signing.id) return false;
  if (!stateMacValid(state, keyFor)) return false;
  const judgement = { mode: 'verified' as const, versions: state.row_versions };
  return classify(conn, registry, judgement, readOverlay(conn), keyFor).every(
    // A new row at its default is signed by the next load only. It allows nothing, so it may wait.
    (finding) => finding.status === 'ok' || finding.caps === false,
  );
}

/** `next` allows something that `now` does not. Values without an order count when they differ. */
function allowsMore(entry: CoveredEntry, key: string, next: Row, now: Row): boolean {
  return entry.columns.some((column) => {
    const [a, b] = [next[column] ?? null, now[column] ?? null];
    return a !== b && narrowerOf(entry, key, column, b, a) !== a;
  });
}

/** The presence of the row narrows, so a backup without it allows more. */
const narrowsByPresence = (entry: CoveredEntry, row: Row) =>
  entry.restoresDeleted?.(row) ?? entry.kind === 'default';

/** A row that is there and gives nothing: a folder that was revoked, a rule that is off. */
const givesNothing = (entry: CoveredEntry, row: Row) =>
  (entry.table === 'trusted_folders' && row.revoked_at !== null) ||
  (entry.table === 'guardrail_rules' && row.enabled === 0);

function widerOf(entry: CoveredEntry, next: Map<string, Row>, now: Map<string, Row>) {
  const wider: { key: string; row: Row }[] = [];
  for (const [key, row] of next) {
    const current = now.get(key);
    const more = current
      ? allowsMore(entry, key, row, current)
      : entry.kind === 'default'
        ? allowsMore(entry, key, row, defaultOf(entry, row))
        : isWider(entry, row);
    if (more && !givesNothing(entry, row)) wider.push({ key, row });
  }
  for (const [key, row] of now) {
    if (next.has(key) || !narrowsByPresence(entry, row)) continue;
    if (entry.kind !== 'default' || allowsMore(entry, key, defaultOf(entry, row), row))
      wider.push({ key, row });
  }
  return wider;
}

/** What `backup` allows and `current` does not, or `undefined` when the restore is a foreign one. */
export function reviewSameMachine(
  current: Conn,
  backup: Conn,
  registry: CoveredRows,
  signing: SigningKey,
): RestoredGrant[] | undefined {
  if (!verifiesUnder(current, registry, signing) || !verifiesUnder(backup, registry, signing))
    return undefined;
  const grants = registry.rowEntries().flatMap((entry) =>
    widerOf(
      entry,
      effectiveRows(backup, registry, entry),
      effectiveRows(current, registry, entry),
    ).map(({ key, row }) => ({
      ...describeGrant(backup, entry.table, key, row),
      id: `${entry.table}/${key}/${sha256Hex(canonicalRow(entry, row))}`,
    })),
  );
  // A kill switch that is engaged now and was not then.
  if (
    effectiveState(current, registry).kill_engaged > effectiveState(backup, registry).kill_engaged
  )
    grants.push({ group: 'other', label: 'guardrails.killSwitch', id: STATE_TABLE });
  return grants;
}

/**
 * Signs every covered row of `conn` in the transaction that seals it, after every step that may
 * still change one. The epoch is newer than both, so no older state can stand for this one.
 */
export function signSameMachine(
  conn: Conn,
  registry: CoveredRows,
  signing: SigningKey,
  options: { after: number; at: number },
): { epoch: number; stateHash: string } {
  const key = rowMacKey(signing.key);
  const state = effectiveState(conn, registry);
  const epoch = Math.max(options.after, state.epoch) + 1;
  const versions: RowVersions = {};
  for (const entry of registry.rowEntries()) {
    const rows = effectiveRows(conn, registry, entry);
    for (const { __mac: _mac, ...found } of readCoveredRows(conn, entry)) {
      const rowKey = keyOf(entry, found);
      const row = rows.get(rowKey);
      if (!row) {
        deleteCovered(conn, entry, rowKey);
        continue;
      }
      const canonical = canonicalRow(entry, row);
      const mac = signRow(signing.id, key, entry.table, rowKey, epoch, canonical);
      updateCovered(conn, entry, rowKey, row, mac);
      (versions[entry.table] ??= {})[rowKey] = epoch;
    }
  }
  const next = { ...state, epoch, row_versions: versions };
  writeState(conn, { ...next, mac: signState(signing.id, key, next) });
  conn.prepare('delete from guardrail_narrowings').run();
  writeMeta(conn, RESETS_META_KEY, undefined, options.at);
  writeMeta(conn, UNCONFIRMED_META_KEY, undefined, options.at);
  writeMeta(conn, SEAL_MARKER_KEY, true, options.at);
  return { epoch, stateHash: stateHash(next) };
}
