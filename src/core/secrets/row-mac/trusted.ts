import type { Buffer } from 'node:buffer';
import type { Db } from '../../db';
import type { Finding } from './classify';
import { copyVersions, stateHash } from './state';
import { verifyRow } from './mac';
import type { CoveredEntry, Row, RowVersions, StateRow } from './types';

/**
 * What this process last verified or signed (L03 §5.14 "Verification at load", "Freshness";
 * adv-m3 tools #2). The load sets it from a `guardrail_state` it verified against the anchor, and
 * every covered write this process commits advances it. Decisions verify each covered row they
 * read against it — MAC **and** `(key, ver)` equal to the version recorded here — so a row changed
 * in the database after the load (a raised budget, an `allow_unsandboxed = 1`, a re-enabled tool, a
 * copied old signed row) is never honoured, whatever `guardrail_state` now says on disk. With the
 * anchor unreadable the rows are verified by MAC only (every mode is capped at `ask` then). The
 * covered values of every row verified or signed are kept too, so a `default` row that fails is
 * read as the narrower of found, default and the last verified value (a disabled tool stays
 * disabled, a lowered budget stays lowered) until the load resets it.
 */

export type StateColumns = Pick<
  StateRow,
  'kill_engaged' | 'engaged_at' | 'engaged_by' | 'review_pending'
>;

export type TrustedSnapshot =
  | {
      mode: 'versions';
      epoch: number;
      versions: RowVersions;
      state: StateColumns;
      /** `stateHash` of the whole `guardrail_state` row. */
      hash: string;
    }
  | { mode: 'mac_only' };

export interface Trusted {
  get(): TrustedSnapshot | null;
  /** From a verified state, or from the state a committed covered write produced. */
  fromState(state: Omit<StateRow, 'mac'>): void;
  macOnly(): void;
  /** Forget everything (a sealing step replaced the rows). */
  clear(): void;
  /** The covered values last verified or signed for `(table, key)` in this process. */
  known(table: string, key: string): Row | undefined;
  remember(table: string, key: string, row: Row): void;
  forget(table: string, key: string): void;
  /**
   * True when `mac` verifies for the row and, unless only MACs can be checked, its version is the
   * one recorded for `(table, key)`. `false` before any load and when the key is not recorded.
   */
  verify(
    table: string,
    key: string,
    canonical: Buffer,
    mac: string,
    keyFor: (id: string) => Buffer | undefined,
  ): boolean;
}

export function createTrusted(): Trusted {
  let snapshot: TrustedSnapshot | null = null;
  const values = new Map<string, Row>();
  const id = (table: string, key: string) => `${table}\u0000${key}`;
  return {
    get: () => snapshot,
    known: (table, key) => values.get(id(table, key)),
    remember(table, key, row) {
      values.set(id(table, key), { ...row });
    },
    forget(table, key) {
      values.delete(id(table, key));
    },
    fromState(state) {
      snapshot = {
        mode: 'versions',
        epoch: state.epoch,
        hash: stateHash(state),
        versions: copyVersions(state.row_versions),
        state: {
          kill_engaged: state.kill_engaged,
          engaged_at: state.engaged_at,
          engaged_by: state.engaged_by,
          review_pending: state.review_pending,
        },
      };
    },
    macOnly() {
      snapshot = { mode: 'mac_only' };
    },
    clear() {
      snapshot = null;
      values.clear();
    },
    verify(table, key, canonical, mac, keyFor) {
      if (snapshot === null) return false;
      const ver = verifyRow(mac, keyFor, table, key, canonical);
      if (ver === null) return false;
      if (snapshot.mode === 'mac_only') return true;
      return snapshot.versions[table]?.[key] === ver;
    },
  };
}

/**
 * A covered row deleted after this process verified or signed it, restored at its last verified
 * values when its entry can rebuild the full row (adv-m3 round 2 tools N9): a deleted budget, an
 * `ask` rule, a `guardrails.*` setting, an `unsandboxed_targets` row.
 */
export function restorable(
  deps: { db: Db; trusted: Trusted },
  entry: CoveredEntry,
  key: string,
): Row | undefined {
  const known = deps.trusted.known(entry.table, key);
  if (known === undefined || !entry.restoreRow) return undefined;
  const keyColumn = entry.key[0] ?? 'id';
  const withKey: Row = { ...known, [keyColumn]: key };
  if (!(entry.restoresDeleted?.(withKey) ?? entry.kind === 'default')) return undefined;
  // Missing targets must never revive an acknowledgement or turn unsandboxed execution on.
  const safe = entry.absentIsDefault ? entry.sanitize(withKey).row : withKey;
  return safe ? (entry.restoreRow(deps.db.conn, safe) ?? undefined) : undefined;
}

/** The covered values of every row the load found verified (adv-m3 tools #2). */
export function rememberVerified(
  deps: { trusted: Trusted },
  findings: readonly Finding[],
  before: StateRow,
) {
  const current = deps.trusted.get();
  for (const f of findings) {
    if (f.status !== 'ok' || f.row === null) continue;
    // The protocol already remembered every row updated by the merge or a later owner write.
    if (
      current?.mode === 'versions' &&
      current.versions[f.entry.table]?.[f.key] !== before.row_versions[f.entry.table]?.[f.key]
    )
      continue;
    const row = f.row;
    deps.trusted.remember(
      f.entry.table,
      f.key,
      Object.fromEntries(f.entry.columns.map((c) => [c, row[c] ?? null])),
    );
  }
}
