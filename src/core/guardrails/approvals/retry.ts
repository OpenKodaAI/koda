import * as z from 'zod';
import {
  ApprovalAnswerSchema,
  type Approval,
  type ApprovalDetails,
} from '@koda/contracts/entities/approval';
import { ReasonCodeSchema } from '@koda/contracts/entities/guardrails';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { ApprovalsContext } from './context';
import type { RetryGrants } from './grants';
import { KIND_SPECS } from './kinds';
import type { RunFacts } from './ports';
import { raiseApproval } from './raise';
import { kindOf, toApproval, type ApprovalRow } from './rows';

/**
 * `approvals.retry` and `approvals.continueWithout` (L09 §3.2, §4.1, §5.8.2 items 6–7; L06 rows
 * 13, 13a, 14). Both act only on an `expired` approval whose run is still held by it, and both are
 * refused `guardrail.killed` while the kill switch is engaged (every kind except
 * `outcome_unknown`, whose Retry is an approval action and no run transition).
 */

export type RetryValue = Approval | { ok: true };

const reasonsOf = (row: ApprovalRow) =>
  z.array(ReasonCodeSchema).parse(JSON.parse(row.reason_codes));

function requireExpired(ctx: ApprovalsContext, id: string): ApprovalRow {
  const row = ctx.store.get(id);
  if (!row) throw new KodaError('approval.not_found', { params: { id } });
  // Its run waits on the host, so the host is asked (L24b §5.18).
  if (row.host_id !== null) throw new KodaError('host.unsupported_operation');
  if (row.state !== 'expired') throw new KodaError('approval.not_expired', { params: { id } });
  return row;
}

/** The run is still held by this expiry (`held(approval-expired)`); otherwise nothing waits. */
function requireHeldRun(ctx: ApprovalsContext, row: ApprovalRow): RunFacts {
  const facts = row.run_id === null ? undefined : ctx.runs.facts(row.run_id);
  if (!facts || facts.status !== 'held' || facts.holdReason !== 'approval-expired') {
    throw new KodaError('approval.not_expired', { params: { id: row.id } });
  }
  return facts;
}

/** A new pending approval with the expired one's card (`limit`, `budget`, `outcome_unknown`). */
function raiseCopy(
  ctx: ApprovalsContext,
  row: ApprovalRow,
  tx: WriteTx,
): { approvalId: string; changeSeq: number } {
  const approval = toApproval(ctx, row);
  return raiseApproval(
    ctx,
    {
      kind: approval.kind,
      runId: approval.runId,
      stepId: approval.stepId,
      details: approval.details,
      options: z.array(ApprovalAnswerSchema).parse(approval.options),
      reasonCodes: approval.reasonCodes,
      toolName: approval.toolName,
      classes: z.array(ToolClassSchema).parse(approval.classes),
      target: approval.target,
      subjectRef: row.subject_ref,
      alwaysOffered: approval.alwaysOffered,
      proposedRule: approval.proposedRule,
      messageId: approval.messageId,
      ...(row.answerable_by === 'local-desktop' ? { answerableBy: 'local-desktop' as const } : {}),
    },
    tx,
  );
}

function view(ctx: ApprovalsContext, id: string): Approval {
  const row = ctx.store.get(id);
  if (!row) throw new KodaError('approval.not_found', { params: { id } });
  return toApproval(ctx, row);
}

/** Retry of an expired `outcome_unknown` approval: a new approval, whatever the run's state. */
function retryUnknown(ctx: ApprovalsContext, row: ApprovalRow, p: Principal) {
  if (principalKind(p) !== 'local-desktop') {
    throw new KodaError('approval.forbidden_principal', { params: { id: row.id } });
  }
  const step = row.step_id;
  if (!step || ctx.calls.info(step)?.status !== 'unknown') {
    throw new KodaError('approval.not_expired', { params: { id: row.id } });
  }
  const pending = ctx.store.pendingOfStep(step);
  if (pending) return { value: toApproval(ctx, pending), changeSeq: ctx.feed.head() };
  return ctx.db.write((tx) => {
    const raised = raiseCopy(ctx, row, tx);
    return { value: view(ctx, raised.approvalId) as RetryValue, changeSeq: raised.changeSeq };
  });
}

function retryDetails(previous: Approval, current: ApprovalDetails | null | undefined) {
  if (!current) return previous.details;
  if (previous.toolName !== 'pr_merge') return current;
  // The original operation remains sealed even if prepared in-memory facts were lost at restart.
  const label = 'guardrails.detail.nonAtomicHead';
  const warning = previous.details.rows.find((row) => row.labelKey === label);
  if (!warning) return current;
  return {
    ...current,
    rows: [warning, ...current.rows.filter((row) => row.labelKey !== label)].slice(0, 20),
  };
}

/** Native `tool` / `instructions.write`: `decide` runs again for the same call (row 13). */
function retryNative(ctx: ApprovalsContext, row: ApprovalRow, facts: RunFacts, tx: WriteTx) {
  const step = row.step_id;
  const decision = step ? ctx.calls.decideAgain(step) : undefined;
  if (!step || !decision) throw new KodaError('approval.not_expired', { params: { id: row.id } });
  if (decision.decision === 'ask') {
    const kind = decision.reasonCodes.includes('persistent_instructions')
      ? 'instructions.write'
      : 'tool';
    const id = raiseApproval(
      ctx,
      {
        kind,
        runId: facts.id,
        stepId: step,
        details: retryDetails(toApproval(ctx, row), decision.details),
        options: KIND_SPECS[kind].options,
        reasonCodes: decision.reasonCodes,
        toolName: row.tool_name,
        classes: z.array(ToolClassSchema).parse(JSON.parse(row.classes)),
        target: row.target,
        alwaysOffered: false,
        sessionOffered: decision.sessionOffered === true,
        messageId: row.message_id,
      },
      tx,
    ).approvalId;
    ctx.runs.retried(facts.id, { kind: 'waiting_approval', approvalId: id }, tx);
    return view(ctx, id);
  }
  ctx.calls.settle(
    step,
    decision.decision === 'allow' ? { kind: 'allow' } : { kind: 'deny', reason: 'policy' },
    tx,
  );
  ctx.runs.retried(facts.id, { kind: 'queued' }, tx);
  return { ok: true } as const;
}

export function retryApproval(
  ctx: ApprovalsContext,
  grants: RetryGrants,
  approvalId: string,
  principal: Principal,
): { value: RetryValue; changeSeq: number } {
  const row = requireExpired(ctx, approvalId);
  const kind = kindOf(row);
  if (row.answerable_by === 'local-desktop' && principalKind(principal) !== 'local-desktop') {
    throw new KodaError('approval.forbidden_principal', { params: { id: row.id } });
  }
  if (kind === 'outcome_unknown') return retryUnknown(ctx, row, principal);
  if (ctx.kill.isEngaged()) throw new KodaError('guardrail.killed');
  if (row.blocking !== 1 || !KIND_SPECS[kind].blocking) {
    throw new KodaError('approval.not_continuable', { params: { id: row.id } });
  }
  const pending = row.step_id
    ? ctx.store.pendingOfStep(row.step_id)
    : row.run_id
      ? ctx.store.pendingOfRun(row.run_id, kind)
      : undefined;
  if (pending) return { value: toApproval(ctx, pending), changeSeq: ctx.feed.head() };
  const facts = requireHeldRun(ctx, row);
  return ctx.db.write((tx) => {
    let value: RetryValue = { ok: true };
    if (kind === 'limit' || kind === 'budget') {
      if (facts.runtime === 'native') {
        const id = raiseCopy(ctx, row, tx).approvalId;
        ctx.runs.retried(facts.id, { kind: 'waiting_approval', approvalId: id }, tx);
        value = view(ctx, id);
      } else {
        grants.markReraise(facts.id, row.id, tx);
        ctx.runs.retried(facts.id, { kind: 'queued' }, tx);
      }
    } else if (kind === 'egress' || (kind === 'tool' && row.step_id === null)) {
      // Nothing waits for this answer any more. The model calls again and a new card asks.
      ctx.runs.retried(facts.id, { kind: 'queued' }, tx);
    } else if (facts.runtime === 'external') {
      const info = row.step_id ? ctx.calls.info(row.step_id) : undefined;
      if (!info || !row.tool_name) {
        throw new KodaError('approval.not_expired', { params: { id: row.id } });
      }
      grants.grant(
        facts.id,
        {
          toolName: row.tool_name,
          inputHash: info.argsDigest,
          reasons: reasonsOf(row),
          approvalId: row.id,
        },
        tx,
      );
      ctx.runs.retried(facts.id, { kind: 'queued' }, tx);
    } else {
      value = retryNative(ctx, row, facts, tx);
    }
    return { value, changeSeq: ctx.touch(tx, row.id) };
  });
}

/** Re-raises the `limit` / `budget` approval Retry marked for an external run's next turn. */
export function reraiseBeforeTurn(
  ctx: ApprovalsContext,
  grants: RetryGrants,
  runId: string,
  tx: WriteTx,
): string | undefined {
  const approvalId = grants.takeReraise(runId, tx);
  const row = approvalId === undefined ? undefined : ctx.store.get(approvalId);
  return row ? raiseCopy(ctx, row, tx).approvalId : undefined;
}

export function continueWithout(
  ctx: ApprovalsContext,
  approvalId: string,
): { value: { ok: true }; changeSeq: number } {
  const row = requireExpired(ctx, approvalId);
  if (row.blocking !== 1 || !KIND_SPECS[kindOf(row)].continuable) {
    throw new KodaError('approval.not_continuable', { params: { id: row.id } });
  }
  if (ctx.kill.isEngaged()) throw new KodaError('guardrail.killed');
  const facts = requireHeldRun(ctx, row);
  return ctx.db.write((tx) => {
    ctx.runs.continuedWithout(facts.id, row.id, tx);
    return { value: { ok: true } as const, changeSeq: ctx.touch(tx, row.id) };
  });
}
