import type { WriteTx } from '../../db';
import type { CancelTimer } from '../../kernel';
import type { ApprovalsContext } from './context';
import type { CallDenial, CancelReason } from './ports';
import { tellRemote } from './remote-call';
import { FLAG_PIN_LIMIT, blockingRun, kindOf, type ApprovalRow } from './rows';

/**
 * Resolutions other than an answer (L09 §4.1): expiry (fails closed: the call is denied and the
 * run held, §5.8.2 item 6, AC 16) and the cancel passes (superseded, run stopped, kill switch,
 * agent deleted, Core restart). Nothing here ever allows a call.
 */

/** Kinds whose waiting call is denied when the approval ends without an answer. */
const CALL_KINDS = new Set(['tool', 'instructions.write', 'egress']);

function isProposal(row: ApprovalRow) {
  return row.kind === 'memory.write' || row.kind === 'memory.delete' || row.kind === 'skill.write';
}

export function resolveProposal(ctx: ApprovalsContext, row: ApprovalRow, tx: WriteTx) {
  if (!isProposal(row)) return;
  const warning = ctx.onResolved?.(tx, row.id);
  if (warning === 'memory.pin_limit' && row.kind === 'memory.write') {
    tx.conn
      .prepare(
        `update approvals set details=json_insert(details,'$[#]',json_object('labelKey',?,'value','true')) where id=?`,
      )
      .run(FLAG_PIN_LIMIT, row.id);
  }
}

function closeLine(ctx: ApprovalsContext, row: ApprovalRow, tx: WriteTx): void {
  if (row.session_id) {
    ctx.log.append(row.session_id, { type: 'approval.resolved', approvalId: row.id }, tx);
  }
  resolveProposal(ctx, row, tx);
  ctx.touch(tx, row.id);
}

/** Expires one pending row; false when it was no longer pending. */
function expireRow(ctx: ApprovalsContext, row: ApprovalRow, tx: WriteTx): boolean {
  if (!ctx.store.expire(tx, row.id)) return false;
  const kind = kindOf(row);
  if (CALL_KINDS.has(kind) && row.step_id) {
    ctx.calls.settle(row.step_id, { kind: 'deny', reason: 'approval_expired' }, tx);
  }
  const runId = blockingRun(ctx, row);
  if (runId) ctx.runs.expired(runId, { id: row.id, kind }, tx);
  ctx.emit(tx, 'approval.expired', 'system', {
    approvalId: row.id,
    kind,
    ...(row.run_id ? { runId: row.run_id } : {}),
  });
  tellRemote(ctx, tx, row, { answer: null, expired: true });
  closeLine(ctx, row, tx);
  return true;
}

/** Expires every pending row due at `now` (boot and the timer), one transaction each. */
export function expireDue(ctx: ApprovalsContext): string[] {
  const expired: string[] = [];
  for (const row of ctx.store.due(ctx.clock.now())) {
    if (ctx.db.write((tx) => expireRow(ctx, row, tx))) expired.push(row.id);
  }
  return expired;
}

export function supersedeProposal(ctx: ApprovalsContext, tx: WriteTx, approvalId: string) {
  const row = ctx.store.get(approvalId);
  if (!row || row.blocking || !isProposal(row)) return false;
  return cancelRow(ctx, row, 'superseded', tx);
}

/** A disconnected app must never settle another approval of the same run. */
export function cancelApp(ctx: ApprovalsContext, tx: WriteTx, id: string) {
  const row = ctx.store.get(id);
  if (!row || row.blocking || row.kind !== 'tool' || !row.step_id) return false;
  return cancelRow(ctx, row, 'superseded', tx);
}

/** A lost CLI request cannot consume a late answer or cancel a sibling's wait. */
export function cancelRuntime(ctx: ApprovalsContext, tx: WriteTx, id: string, stepId: string) {
  const row = ctx.store.get(id);
  if (
    !row ||
    !row.blocking ||
    row.step_id !== stepId ||
    !row.run_id ||
    (row.kind !== 'tool' && row.kind !== 'instructions.write')
  )
    return false;
  const run = ctx.runs.facts(row.run_id);
  if (run?.runtime !== 'external' || !cancelRow(ctx, row, 'superseded', tx)) return false;
  if (run.status === 'waiting_approval' && ctx.store.pendingCount(run.id) === 0) {
    ctx.runs.answered(run.id, { id, kind: kindOf(row), answer: 'deny' }, 'resume', tx);
  }
  return true;
}

/**
 * The question of a call that asked by itself (`stepId: null`, L23 §5.5) is over before an answer.
 * No other question of the run changes; the run goes on when nothing else waits.
 */
export function withdraw(ctx: ApprovalsContext, tx: WriteTx, id: string): boolean {
  const row = ctx.store.get(id);
  if (!row || row.blocking !== 1 || row.kind !== 'tool' || row.step_id !== null || !row.run_id)
    return false;
  if (!cancelRow(ctx, row, 'superseded', tx)) return false;
  const run = ctx.runs.facts(row.run_id);
  if (run?.status === 'waiting_approval' && ctx.store.pendingCount(run.id) === 0)
    ctx.runs.answered(run.id, { id, kind: 'tool', answer: 'deny' }, 'resume', tx);
  return true;
}

/** The run on a host that asked for a call of this computer is over, or must not go on (L24b §5.20). */
export function cancelHostCall(
  ctx: ApprovalsContext,
  tx: WriteTx,
  id: string,
  reason: 'run_stopped' | 'kill_switch',
): boolean {
  const row = ctx.store.get(id);
  return !!row && row.blocking === 0 && cancelRow(ctx, row, reason, tx);
}

/** The device, its connection or its call is gone, and an answer would run nothing. */
export function withdrawCall(ctx: ApprovalsContext, tx: WriteTx, id: string): boolean {
  const row = ctx.store.get(id);
  return row?.kind === 'remote_call' && cancelRow(ctx, row, 'superseded', tx);
}

/** The calls of the Core before this one went with it. */
export function loseCalls(ctx: ApprovalsContext, tx: WriteTx): void {
  for (const row of ctx.store.pendingWhere({ all: true }))
    if (row.kind === 'remote_call') cancelRow(ctx, row, 'core_restart', tx);
}

/** Cancels one pending row with `reason`, denying its waiting call. */
function cancelRow(
  ctx: ApprovalsContext,
  row: ApprovalRow,
  reason: CancelReason,
  tx: WriteTx,
): boolean {
  if (!ctx.store.cancel(tx, row.id, reason)) return false;
  const kind = kindOf(row);
  if (CALL_KINDS.has(kind) && row.step_id) {
    ctx.calls.settle(row.step_id, { kind: 'deny', reason: reason satisfies CallDenial }, tx);
  }
  ctx.emit(tx, 'approval.resolved', 'system', {
    approvalId: row.id,
    kind,
    answer: null,
    answeredBy: null,
    resolutionReason: reason,
  });
  tellRemote(ctx, tx, row, { answer: null, expired: false });
  closeLine(ctx, row, tx);
  return true;
}

/**
 * A new user message (steer) in the run's conversation (§4.1, L06 rows 16, 16a; AC 17): its
 * pending blocking approvals are cancelled `superseded` and their calls denied, except when an
 * `outcome_unknown` approval of the run is pending — then nothing is superseded and the steer
 * waits. A device steer that L06 row 16b queues does not call this.
 */
export function supersede(
  ctx: ApprovalsContext,
  runId: string,
  tx: WriteTx,
): { superseded: string[]; steerWaits: boolean } {
  const pending = ctx.store.pendingWhere({ runId });
  if (pending.some((row) => row.kind === 'outcome_unknown')) {
    return { superseded: [], steerWaits: true };
  }
  const superseded = pending
    .filter((row) => row.blocking === 1)
    .filter((row) => cancelRow(ctx, row, 'superseded', tx))
    .map((row) => row.id);
  return { superseded, steerWaits: false };
}

/**
 * The cancel passes of §4.1. `outcome_unknown` approvals are never cancelled by a stop or the
 * kill switch: the user must still say whether the call happened (§5.16, L06 §6.2).
 */
export function cancelPending(
  ctx: ApprovalsContext,
  scope: { runId: string } | { agentId: string } | { all: true },
  reason: CancelReason,
  tx: WriteTx,
): string[] {
  const keepUnknown = reason === 'kill_switch' || reason === 'run_stopped';
  return (
    ctx.store
      .pendingWhere(scope)
      // A completed command remains on disk. Its review can outlive the interrupted run.
      .filter(
        (row) =>
          !(reason === 'core_restart' && row.kind === 'instructions.write' && row.blocking === 0),
      )
      .filter((row) => !(keepUnknown && row.kind === 'outcome_unknown'))
      .filter((row) => cancelRow(ctx, row, reason, tx))
      .map((row) => row.id)
  );
}

/** Keeps one clock timer armed at the earliest `expires_at` of a pending row. */
export function createExpiryTimer(ctx: ApprovalsContext) {
  let cancel: CancelTimer | undefined;
  let stopped = false;
  const arm = (): void => {
    cancel?.();
    cancel = undefined;
    if (stopped) return;
    const next = ctx.store.nextExpiry();
    if (next === null) return;
    cancel = ctx.clock.setTimer(Math.max(0, next - ctx.clock.now()), () => {
      cancel = undefined;
      try {
        expireDue(ctx);
      } catch (error) {
        ctx.logger.error('approval expiry failed', { error });
      }
      arm();
    });
  };
  return {
    arm,
    stop(): void {
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
