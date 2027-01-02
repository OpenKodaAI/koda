import type { Buffer } from 'node:buffer';
import type { Db, JsonValue, WriteTx } from '../../db';
import { isKodaError, type Clock, type Logger } from '../../kernel';
import type { CoveredRows } from '../covered-rows';
import { canonicalRow, isWider, keyOf, readCoveredRows } from '../covered-rows';
import type { AnchorStore } from './anchor';
import { classify, type Judgement } from './classify';
import { applyOverlay, readOverlay } from './overlay';
import { buildPlan, isEmptyPlan, type Plan } from './plan';
import type { PrepareOptions, Protocol } from './protocol';
import {
  UNCONFIRMED_META_KEY,
  clearUnconfirmed,
  markUnconfirmed,
  unconfirmedRows,
  unconfirmedState,
  writeMeta,
  type Reporter,
  type RowRefs,
} from './report';
import { dataEpochOf } from './seal';
import { deleteCovered, insertRow, updateCovered } from './sql';
import { MISSING_STATE, STATE_TABLE, readState, stateHash, stateMacValid } from './state';
import { rememberVerified, restorable, type Trusted } from './trusted';
import type { Anchor, CoveredChangeInput, StateRow } from './types';

/**
 * Verification at load (L03 §5.14; cache build and `vault.unlocked`). `guardrail_state` has two
 * outcomes, verified (or the reset case) and full failure; the rows are then judged against
 * `row_versions`, failing rows reset, the overlay merged, and everything written in one covered
 * write. With the anchor unreadable the rows are checked by MAC only and every mode is capped
 * until "Confirm these permissions".
 */

export type LoadStatus = 'verified' | 'reset_case' | 'full_failure' | 'anchor_unconfirmed';

export interface LoadDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  registry: CoveredRows;
  protocol: Protocol;
  reporter: Reporter;
  keyFor(keyId: string): Buffer | undefined;
  anchor(): Promise<AnchorStore>;
  /** Publishes the `guardrails` topic in the write's transaction (L01 §5.8). */
  publish?(tx: WriteTx): void;
  /** What decisions verify rows against (adv-m3 tools #2). */
  trusted: Trusted;
}

function judge(
  state: StateRow,
  anchor: Anchor,
  dataEpoch: string | undefined,
  keyFor: LoadDeps['keyFor'],
) {
  const hash = stateHash(state);
  if (stateMacValid(state, keyFor)) {
    if (hash === anchor.stateHash) return { status: 'verified' as const, pending: false };
    if (anchor.pending && hash === anchor.pending.stateHash && anchor.pending.reset === undefined) {
      return { status: 'verified' as const, pending: true };
    }
  }
  if (state.mac === 'unsigned' && dataEpoch !== undefined) {
    const marked = [anchor, anchor.pending].some(
      (a) => a !== undefined && a.reset === dataEpoch && a.stateHash === hash,
    );
    if (marked) return { status: 'reset_case' as const, pending: false, priorReset: dataEpoch };
  }
  return { status: 'full_failure' as const, pending: false };
}

/** The covered rows that allow more than their defaults (L03 §5.14 "Anchor unreadable"). */
export function widerRows(db: Db, registry: CoveredRows): RowRefs {
  const overlay = readOverlay(db.conn);
  const refs: RowRefs = [];
  for (const entry of registry.rowEntries()) {
    for (const found of readCoveredRows(db.conn, entry)) {
      const { __mac: _mac, ...row } = found;
      const key = keyOf(entry, row);
      const effective = applyOverlay(registry, overlay, entry.table, key, row);
      if (effective !== null && isWider(entry, effective)) {
        refs.push({ table: entry.table, id: (key || '-').slice(0, 256) });
      }
    }
  }
  return refs.slice(0, 500);
}

function changesOf(plan: Plan): CoveredChangeInput[] {
  const changes: CoveredChangeInput[] = plan.ops.map((op) => ({
    table: op.entry.table,
    key: op.key,
    op: op.kind === 'insert' ? 'insert' : op.kind === 'update' ? 'update' : 'delete',
  }));
  changes.push({ table: STATE_TABLE, key: '1', op: 'update', values: { ...plan.state } });
  return changes;
}

function writePlan(deps: LoadDeps, tx: WriteTx, plan: Plan, ticket: unknown, forced: boolean) {
  const before = readState(tx.conn);
  for (const op of plan.ops) {
    switch (op.kind) {
      case 'update': {
        const mac = deps.protocol.rowMac(
          op.entry.table,
          op.key,
          canonicalRow(op.entry, op.row),
          tx,
          ticket,
        );
        updateCovered(tx.conn, op.entry, op.key, op.row, mac);
        break;
      }
      case 'insert': {
        const mac = deps.protocol.rowMac(
          op.entry.table,
          op.key,
          canonicalRow(op.entry, op.row),
          tx,
          ticket,
        );
        insertRow(tx.conn, op.entry, op.row, mac);
        break;
      }
      case 'delete':
        deleteCovered(tx.conn, op.entry, op.key);
        break;
      case 'forget':
        break;
    }
  }
  deps.protocol.apply(tx, ticket);
  const del = tx.conn.prepare('delete from guardrail_narrowings where id = ?');
  for (const id of plan.overlayIds) del.run(id);
  deps.reporter.report(tx, plan.resets, deps.clock.now());
  // Re-signing alone (the reset case) changes no decision: the topic is published only when an
  // effective value can have changed.
  if (forced || changesDecisions(plan, before)) deps.publish?.(tx);
}

function changesDecisions(plan: Plan, before: StateRow): boolean {
  return (
    plan.resets.some((r) => r.caps || r.action !== 'kept_narrower') ||
    plan.overlayIds.length > 0 ||
    plan.ops.some((op) => op.kind === 'insert' || op.kind === 'delete') ||
    plan.state.kill_engaged !== before.kill_engaged ||
    plan.state.review_pending !== before.review_pending
  );
}

/** Writes `plan` through the protocol; a stale ticket (`db.conflict`) is retried once. */
export async function executePlan(
  deps: LoadDeps,
  plan: Plan,
  extra?: (tx: WriteTx) => void,
  fromLoad = false,
  verification?: Pick<PrepareOptions, 'expectStateHash' | 'priorReset'>,
) {
  for (let attempt = 0; ; attempt++) {
    const ticket = await deps.protocol.prepare(changesOf(plan), {
      replaceVersions: plan.replaceVersions,
      ...(plan.verifiedEpoch !== undefined ? { verifiedEpoch: plan.verifiedEpoch } : {}),
      fromLoad,
      ...verification,
    });
    try {
      deps.db.write((tx) => {
        writePlan(deps, tx, plan, ticket, extra !== undefined);
        extra?.(tx);
      });
      return;
    } catch (error) {
      if (attempt === 0 && isKodaError(error) && error.code === 'db.conflict') continue;
      throw error;
    }
  }
}

function loadContext(deps: LoadDeps, state: StateRow, status: ReturnType<typeof judge>['status']) {
  const snap = deps.trusted.get();
  const prior = status === 'full_failure' && snap?.mode === 'versions' ? snap : undefined;
  const judgement: Judgement =
    status === 'verified'
      ? { mode: 'verified', versions: state.row_versions }
      : prior
        ? { mode: 'full_failure', versions: prior.versions }
        : { mode: status };
  // Merge pending kill-switch narrowings only after recovering the previous switch state.
  const keepSwitch = prior && (prior.state.kill_engaged === 1 || state.mac === MISSING_STATE);
  return { prior, judgement, recovered: keepSwitch ? { ...state, ...prior.state } : state };
}

export async function runLoad(deps: LoadDeps): Promise<LoadStatus> {
  const store = await deps.anchor();
  const read = await store.read();
  const state = readState(deps.db.conn);
  const overlay = readOverlay(deps.db.conn);
  if (read.status !== 'ok') return unconfirmed(deps, state);

  const dataEpoch = dataEpochOf(deps.db.conn);
  const verdict = judge(state, read.anchor, dataEpoch, deps.keyFor);
  const { prior, judgement, recovered } = loadContext(deps, state, verdict.status);
  if (verdict.status === 'verified') confirmLate(deps, state);
  const findings = classify(deps.db.conn, deps.registry, judgement, overlay, deps.keyFor);
  const plan = buildPlan({
    registry: deps.registry,
    judgement,
    findings,
    overlay,
    state: recovered,
    merge: true,
    known: deps.trusted.known,
    restore: (entry, key) => restorable(deps, entry, key),
  });
  if (verdict.status === 'full_failure') {
    plan.verifiedEpoch = Math.max(
      read.anchor.epoch,
      read.anchor.pending?.epoch ?? 0,
      prior?.epoch ?? 0,
    );
  }
  if (!isEmptyPlan(plan, state)) {
    // The commit records the signed state as what decisions verify against.
    // Judged on `state`: a covered write committed meanwhile makes the plan stale (db.conflict).
    await executePlan(deps, plan, undefined, true, {
      expectStateHash: stateHash(state),
      ...(verdict.status === 'reset_case' ? { priorReset: verdict.priorReset } : {}),
    });
    rememberVerified(deps, findings, state);
  } else {
    // Nothing to write: the state judged above is the reference — unless a covered write
    // committed while the load awaited the anchor, whose own commit already set a newer one.
    if (stateHash(readState(deps.db.conn)) === stateHash(state)) {
      rememberVerified(deps, findings, state);
      deps.trusted.fromState(state);
    }
    if (verdict.pending && store.kind === 'bridge') {
      // Finish write-protocol step 3 of a commit whose step 3 never ran.
      await deps.protocol.finishPending(store, state);
    }
  }
  return verdict.status;
}

/** The anchor is readable again and names the state that could not be confirmed (R5840). */
function confirmLate(deps: LoadDeps, state: StateRow): void {
  const { conn } = deps.db;
  if (unconfirmedRows(conn) === null || unconfirmedState(conn) !== stateHash(state)) return;
  deps.db.write((tx) => {
    clearUnconfirmed(tx.conn, deps.clock.now());
    deps.publish?.(tx);
  });
}

/** "Anchor unreadable": rows by MAC only, the wider rows listed, every mode capped. */
async function unconfirmed(deps: LoadDeps, state: StateRow): Promise<LoadStatus> {
  // Without the anchor only MACs can be checked (every mode stays capped at `ask`).
  deps.trusted.macOnly();
  if (unconfirmedRows(deps.db.conn) === null) {
    // Before any repair below writes an anchor of its own.
    deps.db.write((tx) => markUnconfirmed(tx.conn, stateHash(state), deps.clock.now()));
  }
  if (state.mac !== 'unsigned' && stateMacValid(state, deps.keyFor)) {
    const findings = classify(deps.db.conn, deps.registry, { mode: 'mac_only' }, [], deps.keyFor);
    const plan = buildPlan({
      registry: deps.registry,
      judgement: { mode: 'mac_only' },
      findings,
      overlay: [],
      state,
      merge: false,
      known: deps.trusted.known,
    });
    if (plan.resets.length > 0) {
      try {
        await executePlan(deps, plan, undefined, true);
      } catch (error) {
        deps.logger.warn('integrity resets deferred: anchor unavailable', { error });
      }
    }
  }
  const rows = widerRows(deps.db, deps.registry);
  // Reported once per change: a repeated load with the same rows writes and emits nothing.
  if (JSON.stringify(unconfirmedRows(deps.db.conn)) === JSON.stringify(rows))
    return 'anchor_unconfirmed';
  deps.db.write((tx) => {
    writeMeta(tx.conn, UNCONFIRMED_META_KEY, rows as unknown as JsonValue, deps.clock.now());
    deps.reporter.emit(tx, 'guardrails.anchor_unconfirmed', { rows });
    deps.publish?.(tx);
  });
  return 'anchor_unconfirmed';
}
