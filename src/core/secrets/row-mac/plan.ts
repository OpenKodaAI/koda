import type { CoveredRows } from '../covered-rows';
import { keyOf, narrowerOf } from '../covered-rows';
import type { Finding, Judgement } from './classify';
import { resetRow } from './entries/helpers';
import { REVOKED_COLUMN, applyOverlay, type OverlayRow } from './overlay';
import { MISSING_STATE, STATE_TABLE } from './state';
import type { CoveredEntry, ResetRecord, Row, StateRow } from './types';

/**
 * Turns the findings of a load into one covered write (L03 §5.14 items 1–3): resets of failing
 * rows, re-signing of every row in the reset case and the full failure, the merge of the overlay
 * rows, and the next `guardrail_state` values (`review_pending`, the kill switch).
 */

export type Op =
  | { kind: 'update'; entry: CoveredEntry; key: string; row: Row }
  | { kind: 'insert'; entry: CoveredEntry; key: string; row: Row }
  | { kind: 'delete'; entry: CoveredEntry; key: string }
  /** The key leaves `row_versions` without a SQL change (an expected delete). */
  | { kind: 'forget'; entry: CoveredEntry; key: string };

export interface Plan {
  ops: Op[];
  resets: ResetRecord[];
  overlayIds: number[];
  state: Pick<StateRow, 'kill_engaged' | 'engaged_at' | 'engaged_by' | 'review_pending'>;
  /** Start `row_versions` from `{}` (reset case, full failure): found versions are not trusted. */
  replaceVersions: boolean;
  /** Last trusted epoch when the state row cannot supply it. */
  verifiedEpoch?: number;
}

function covered(entry: CoveredEntry, row: Row): Row {
  return Object.fromEntries(entry.columns.map((c) => [c, row[c] ?? null]));
}

function sameCovered(entry: CoveredEntry, a: Row, b: Row): boolean {
  return entry.columns.every((c) => (a[c] ?? null) === (b[c] ?? null));
}

/** The implicit row of an absent key in a table whose absent rows are the default. */
function absentDefault(entry: CoveredEntry, o: OverlayRow): Row | undefined {
  const [keyColumn] = entry.key;
  if (!entry.absentIsDefault || !entry.defaultFor || entry.key.length !== 1 || !keyColumn)
    return undefined;
  if (o.col === REVOKED_COLUMN) return undefined;
  const dflt = entry.defaultFor({ [keyColumn]: o.row_key });
  return { ...covered(entry, dflt), [keyColumn]: o.row_key };
}

/**
 * A different primary key occupying a verified scope is an insertion, not the owner's budget.
 * Reserve each original scope before scheduling the writes so a replacement cannot block repair.
 */
function reservedScopes(
  findings: readonly Finding[],
  known?: (table: string, key: string) => Row | undefined,
) {
  const reserved = new Map<string, string>();
  for (const { entry, key, expectedDelete } of findings) {
    if (!entry.scopeOf || expectedDelete) continue;
    const reference =
      known?.(entry.table, key) ?? entry.seeded?.().find((s) => keyOf(entry, s) === key);
    if (reference) reserved.set(entry.scopeOf(reference), key);
  }
  return reserved;
}

export function buildPlan(input: {
  registry: CoveredRows;
  judgement: Judgement;
  findings: readonly Finding[];
  overlay: readonly OverlayRow[];
  state: StateRow;
  /** Merge the overlay (unlocked with the anchor reachable). */
  merge: boolean;
  known?(table: string, key: string): Row | undefined;
  /**
   * The full row a deleted row is restored as (its last verified values, adv-m3 round 2 tools
   * N9), or `undefined` when it cannot be (only reported).
   */
  restore?(entry: CoveredEntry, key: string): Row | undefined;
}): Plan {
  const { registry, judgement, findings } = input;
  const signAll = judgement.mode === 'reset_case' || judgement.mode === 'full_failure';
  const reserved = reservedScopes(findings, input.known);
  const ops = new Map<string, Op>();
  const resets: ResetRecord[] = [];
  const live = new Map<string, Row>();
  const id = (table: string, key: string) => `${table}\u0000${key}`;

  function planDeletion(f: Finding, k: string) {
    if (f.expectedDelete) {
      ops.set(k, { kind: 'forget', entry: f.entry, key: f.key });
      return;
    }
    // Restored at its last verified values (N9) where its entry can rebuild it, else reported.
    const restored = input.restore?.(f.entry, f.key);
    resets.push({
      table: f.entry.table,
      key: f.key,
      cause: 'deleted',
      action: restored ? 'kept_narrower' : 'removed',
      found: {},
      caps: true,
    });
    const seeded = restored ?? f.entry.seeded?.().find((s) => keyOf(f.entry, s) === f.key);
    if (seeded) {
      ops.set(k, { kind: 'insert', entry: f.entry, key: f.key, row: { ...seeded } });
      live.set(k, seeded);
    } else {
      ops.set(k, { kind: 'forget', entry: f.entry, key: f.key });
    }
  }

  function planReset(f: Finding, k: string, found: Row) {
    const original = input.known?.(f.entry.table, f.key);
    const owner = f.entry.scopeOf && reserved.get(f.entry.scopeOf(found));
    const retained = f.entry.kind === 'grant' && input.restore?.(f.entry, f.key);
    const reset =
      owner && owner !== f.key && !original
        ? { row: null, action: 'removed' as const }
        : retained
          ? { row: retained, action: 'kept_narrower' as const }
          : resetRow(f.entry, found, original);
    resets.push({
      table: f.entry.table,
      key: f.key,
      cause: f.cause ?? 'mac_mismatch',
      action: reset.action,
      found: covered(f.entry, found),
      caps: f.caps ?? true,
    });
    if (reset.row === null) {
      ops.set(k, { kind: 'delete', entry: f.entry, key: f.key });
    } else {
      ops.set(k, { kind: 'update', entry: f.entry, key: f.key, row: reset.row });
      live.set(k, reset.row);
    }
  }

  for (const f of findings) {
    const k = id(f.entry.table, f.key);
    if (f.row === null) planDeletion(f, k);
    else if (f.status === 'failing') planReset(f, k, f.row);
    else {
      live.set(k, f.row);
      if (signAll) ops.set(k, { kind: 'update', entry: f.entry, key: f.key, row: f.row });
    }
  }

  function mergeRow(o: OverlayRow) {
    const entry = registry.get(o.tbl);
    if (!entry) return;
    const k = id(o.tbl, o.row_key);
    const row = live.get(k) ?? absentDefault(entry, o);
    if (!row) return; // its covered row no longer exists: the overlay row is just deleted
    const absent = !live.has(k) || ops.get(k)?.kind === 'insert';
    const merged = applyOverlay(registry, [o], o.tbl, o.row_key, row);
    if (merged === null) {
      ops.set(k, { kind: 'delete', entry, key: o.row_key });
      live.delete(k);
    } else if (!sameCovered(entry, merged, row)) {
      ops.set(k, { kind: absent ? 'insert' : 'update', entry, key: o.row_key, row: merged });
      live.set(k, merged);
    }
  }

  // State: in the reset case and the full failure the found values are not trusted beyond the
  // narrower of found and default (the kill switch stays engaged if found engaged).
  const stateEntry = registry.get(STATE_TABLE);
  let state: Plan['state'] = {
    kill_engaged: input.state.kill_engaged,
    engaged_at: input.state.engaged_at,
    engaged_by: input.state.engaged_by,
    review_pending: input.state.review_pending,
  };
  if (stateEntry && judgement.mode === 'full_failure') {
    resets.push({
      table: STATE_TABLE,
      key: '1',
      cause:
        input.state.mac === MISSING_STATE
          ? 'deleted'
          : input.state.mac === 'unsigned'
            ? 'unsigned'
            : 'anchor',
      action: 'kept_narrower',
      found: covered(stateEntry, state as Row),
      caps: true,
    });
  }

  const overlayIds: number[] = [];
  if (input.merge) {
    for (const o of input.overlay) {
      overlayIds.push(o.id);
      if (o.tbl === STATE_TABLE && stateEntry && o.col !== REVOKED_COLUMN) {
        state = {
          ...state,
          [o.col]: narrowerOf(stateEntry, '1', o.col, (state as Row)[o.col] ?? null, o.value),
        };
        continue;
      }
      mergeRow(o);
    }
  }

  if (resets.some((r) => r.caps)) state = { ...state, review_pending: 1 };
  if (state.kill_engaged === 1 && state.engaged_at === null) state = { ...state, engaged_at: 0 };
  // Release occupied unique scopes before restoring their verified owners.
  const ordered = [...ops.values()].sort(
    (a, b) => Number(b.kind === 'delete') - Number(a.kind === 'delete'),
  );
  return { ops: ordered, resets, overlayIds, state, replaceVersions: signAll };
}

/** True when the plan changes nothing (a verified load with nothing to merge). */
export function isEmptyPlan(plan: Plan, state: StateRow): boolean {
  return (
    plan.resets.length === 0 &&
    plan.ops.length === 0 &&
    plan.overlayIds.length === 0 &&
    plan.state.kill_engaged === state.kill_engaged &&
    plan.state.review_pending === state.review_pending &&
    plan.state.engaged_at === state.engaged_at &&
    plan.state.engaged_by === state.engaged_by
  );
}
