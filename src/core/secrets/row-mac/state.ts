import type Database from 'better-sqlite3';
import { Buffer } from 'node:buffer';
import type { KeyObject } from 'node:crypto';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { CoveredRows } from '../covered-rows';
import { sha256Hex, signRow, verifyRow } from './mac';
import type { CoveredChangeInput, RowVersions, StateRow } from './types';

/**
 * `guardrail_state` (L09 §2.4) as the row MAC sees it: the guardrail epoch, `row_versions` and its
 * own covered values (kill switch, `review_pending`), under its own MAC at version `epoch`. Its
 * canonical bytes are also what the anchor's `stateHash` hashes (L03 §5.14 "Freshness").
 */

export const STATE_TABLE = 'guardrail_state';
export const STATE_KEY = '1';
export const MISSING_STATE = 'missing';

const VersionsSchema = z.record(
  z.string().min(1).max(64),
  z.record(z.string().min(1).max(512), z.number().int().nonnegative()),
);

interface RawState {
  kill_engaged: number;
  engaged_at: number | null;
  engaged_by: string | null;
  epoch: number;
  row_versions: string;
  review_pending: number;
  mac: string;
}

/** Reads the one row; a malformed `row_versions` reads as `{}` (it then fails its MAC). */
export function readState(conn: Database.Database): StateRow {
  const raw = conn
    .prepare(
      `select kill_engaged, engaged_at, engaged_by, epoch, row_versions, review_pending, mac
         from guardrail_state where id = 1`,
    )
    .get() as RawState | undefined;
  // The singleton is itself covered. A deletion must reach the full-failure repair path even
  // at cold boot, when the previous switch state and epoch cannot be read from the database.
  if (!raw)
    return {
      kill_engaged: 1,
      engaged_at: 0,
      engaged_by: 'system',
      epoch: 0,
      row_versions: {},
      review_pending: 1,
      mac: MISSING_STATE,
    };
  let versions: RowVersions = {};
  try {
    const parsed = VersionsSchema.safeParse(JSON.parse(raw.row_versions));
    if (parsed.success) versions = parsed.data;
  } catch {
    versions = {};
  }
  return { ...raw, row_versions: versions };
}

/** `row_versions` with tables and keys in a stable order. */
export function canonicalVersions(versions: RowVersions): string {
  const tables = Object.keys(versions).sort();
  const sorted: RowVersions = {};
  for (const table of tables) {
    const rows = versions[table] ?? {};
    const keys = Object.keys(rows).sort();
    if (keys.length === 0) continue;
    sorted[table] = Object.fromEntries(keys.map((k) => [k, rows[k] ?? 0]));
  }
  return JSON.stringify(sorted);
}

export function canonicalState(state: Omit<StateRow, 'mac'>): Buffer {
  return Buffer.from(
    JSON.stringify([
      state.kill_engaged,
      state.engaged_at,
      state.engaged_by,
      state.epoch,
      canonicalVersions(state.row_versions),
      state.review_pending,
    ]),
    'utf8',
  );
}

export function stateHash(state: Omit<StateRow, 'mac'>): string {
  return sha256Hex(canonicalState(state));
}

export function signState(keyId: string, key: KeyObject, state: Omit<StateRow, 'mac'>): string {
  return signRow(keyId, key, STATE_TABLE, STATE_KEY, state.epoch, canonicalState(state));
}

/** True when the state's MAC verifies at its own epoch. */
export function stateMacValid(state: StateRow, keyFor: (id: string) => Buffer | undefined) {
  const ver = verifyRow(state.mac, keyFor, STATE_TABLE, STATE_KEY, canonicalState(state));
  return ver !== null && ver === state.epoch;
}

export function writeState(conn: Database.Database, state: StateRow): void {
  conn
    .prepare(
      `insert into guardrail_state
         (id, kill_engaged, engaged_at, engaged_by, epoch, row_versions, review_pending, mac)
         values (1, ?, ?, ?, ?, ?, ?, ?)
         on conflict (id) do update set kill_engaged = excluded.kill_engaged,
         engaged_at = excluded.engaged_at, engaged_by = excluded.engaged_by,
         epoch = excluded.epoch, row_versions = excluded.row_versions,
         review_pending = excluded.review_pending, mac = excluded.mac`,
    )
    .run(
      state.kill_engaged,
      state.engaged_at,
      state.engaged_by,
      state.epoch,
      canonicalVersions(state.row_versions),
      state.review_pending,
      state.mac,
    );
}

/** A deep copy of `row_versions`. */
export function copyVersions(versions: RowVersions): RowVersions {
  return Object.fromEntries(Object.entries(versions).map(([t, rows]) => [t, { ...rows }]));
}

const STATE_COLUMNS = ['kill_engaged', 'engaged_at', 'engaged_by', 'review_pending'] as const;

export function nextState(
  registry: CoveredRows,
  state: StateRow,
  changes: readonly CoveredChangeInput[],
  replaceVersions: boolean,
) {
  const versions = replaceVersions ? {} : copyVersions(state.row_versions);
  const next: Omit<StateRow, 'mac'> = {
    ...state,
    epoch: state.epoch + 1,
    row_versions: versions,
  };
  for (const change of changes) {
    if (change.table === STATE_TABLE) {
      for (const column of STATE_COLUMNS) {
        const value = change.values?.[column];
        if (value !== undefined) (next as Record<string, unknown>)[column] = value;
      }
      continue;
    }
    if (!registry.get(change.table)) {
      throw new KodaError('core.internal', { detail: `not a covered table: ${change.table}` });
    }
    const rows = (versions[change.table] ??= {});
    if (change.op === 'delete') delete rows[change.key];
    else rows[change.key] = next.epoch;
  }
  const { mac: _mac, ...plain } = next as StateRow;
  return plain;
}
