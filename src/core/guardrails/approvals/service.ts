import type { Approval } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { Decision } from '../ports';
import { answerApproval, type AnswerInput, type AnswerOutcome } from './answer';
import { createApprovalCopies, type ApprovalCopies } from './copies';
import { createApprovalsContext, type ApprovalsDeps } from './context';
import { createRetryGrants, type RetryGrants } from './grants';
import { listApprovals, type ListApprovalsInput } from './list';
import type { ApprovalRequest, CancelReason } from './ports';
import { raiseApproval } from './raise';
import {
  cancelApp,
  cancelHostCall,
  cancelPending,
  cancelRuntime,
  withdraw,
  withdrawCall,
  createExpiryTimer,
  expireDue,
  loseCalls,
  supersede,
  supersedeProposal,
} from './resolve';
import { continueWithout, reraiseBeforeTurn, retryApproval, type RetryValue } from './retry';
import { toApproval } from './rows';

/**
 * The approvals service of package A (L09 §4.1, §5.8): it satisfies the frozen `Approvals` port
 * of `guardrails/ports.ts` (`raise`) and adds the RPC operations, the cancel passes other
 * modules trigger, the expiry timer and the external-runtime retry grant.
 */
export interface ApprovalsService {
  raise(input: ApprovalRequest, tx: WriteTx): { approvalId: string };
  /** `viewer`: who reads it. Its own challenges are in what a device gets. */
  list(
    input: ListApprovalsInput,
    viewer?: Principal,
  ): { items: Approval[]; nextCursor: string | null };
  get(approvalId: string, viewer?: Principal): Approval;
  /** `answerable_by` of a row for the interceptor's `accessFor` (undefined: no such row). */
  accessRow(approvalId: string): { answerableBy: 'any' | 'local-desktop' } | undefined;
  answer(input: AnswerInput, principal: Principal): Promise<AnswerOutcome>;
  /** On a host: an answer that its desktop passes on. */
  answerForwarded(input: AnswerInput, principal: Principal): Promise<AnswerOutcome>;
  /** The approvals of hosts that are shown here (L24b §4.7). */
  copies: ApprovalCopies;
  retry(approvalId: string, principal: Principal): { value: RetryValue; changeSeq: number };
  continueWithout(approvalId: string): { value: { ok: true }; changeSeq: number };
  cancelRuntime(tx: WriteTx, id: string, stepId: string): boolean;
  cancelApp(tx: WriteTx, approvalId: string): boolean;
  /** Takes back one question without a step (L23 §5.5). */
  withdraw(tx: WriteTx, approvalId: string): boolean;
  /** The question of a call that a run on a host made here, when that run is over (L24b §5.20). */
  cancelHostCall(tx: WriteTx, approvalId: string, reason: 'run_stopped' | 'kill_switch'): boolean;
  supersedeProposal(tx: WriteTx, approvalId: string): boolean;
  /** S on a steer (L06 rows 16, 16a): supersede the run's blocking approvals. */
  supersede(runId: string, tx: WriteTx): { superseded: string[]; steerWaits: boolean };
  /** Run stopped (`run_stopped`), agent deleted, Core restart of an external run, kill switch. */
  cancel(
    scope: { runId: string } | { agentId: string } | { all: true },
    reason: CancelReason,
    tx: WriteTx,
  ): string[];
  /** Expires every pending row due now (boot sweep, §4.1) and arms the timer. */
  start(): string[];
  stop(): void;
  /** The call of a device is over before an answer, or its view has something new (L24 §5.9). */
  withdrawCall(tx: WriteTx, approvalId: string): boolean;
  refreshCall(tx: WriteTx, approvalId: string): void;
  loseCalls(tx: WriteTx): void;
  /** At boot there is no in-memory permission to go with an outstanding wait. */
  takeLostRetries(tx: WriteTx): string[];
  /** External runtimes: the CLI's repeat of a timed-out call (§5.8.2 item 7). */
  retryApprovalId?: RetryGrants['retryApprovalId'];
  consumeRuntimeRetry: RetryGrants['consume'];
  consumeRetryGrant(
    runId: string,
    call: { toolName: string; inputHash: string },
    decision: Decision,
  ): boolean;
  /** External runtimes: the grant lapses at turn end. */
  endTurn(runId: string): void;
  /** External runtimes: the `limit` / `budget` approval Retry re-raises before the turn. */
  reraiseBeforeTurn(runId: string, tx: WriteTx): string | undefined;
}

export function createApprovals(deps: ApprovalsDeps): ApprovalsService {
  const ctx = createApprovalsContext(deps);
  const grants = createRetryGrants(deps.db);
  const timer = createExpiryTimer(ctx);
  return {
    raise(input, tx) {
      const raised = raiseApproval(ctx, input, tx);
      tx.afterCommit(timer.arm);
      return { approvalId: raised.approvalId };
    },
    list: (input, viewer) => listApprovals(ctx, input, viewer),
    get(approvalId, viewer) {
      const row = ctx.store.get(approvalId);
      if (!row) throw new KodaError('approval.not_found', { params: { id: approvalId } });
      return toApproval(ctx, row, viewer);
    },
    accessRow(approvalId) {
      const row = ctx.store.get(approvalId);
      if (!row) return undefined;
      return { answerableBy: row.answerable_by === 'local-desktop' ? 'local-desktop' : 'any' };
    },
    answer: (input, principal) => answerApproval(ctx, input, principal),
    answerForwarded: (input, principal) =>
      answerApproval(ctx, input, principal, { forwarded: true }),
    copies: createApprovalCopies(ctx),
    retry(approvalId, principal) {
      const result = retryApproval(ctx, grants, approvalId, principal);
      timer.arm();
      return result;
    },
    continueWithout: (approvalId) => continueWithout(ctx, approvalId),
    cancelRuntime: (tx, id, stepId) => cancelRuntime(ctx, tx, id, stepId),
    cancelApp: (tx, id) => cancelApp(ctx, tx, id),
    withdraw: (tx, id) => withdraw(ctx, tx, id),
    cancelHostCall: (tx, id, reason) => cancelHostCall(ctx, tx, id, reason),
    withdrawCall: (tx, id) => withdrawCall(ctx, tx, id),
    loseCalls: (tx) => loseCalls(ctx, tx),
    refreshCall(tx, id) {
      if (ctx.store.get(id)?.state === 'pending') ctx.touch(tx, id);
    },
    supersedeProposal: (tx, id) => supersedeProposal(ctx, tx, id),
    supersede: (runId, tx) => supersede(ctx, runId, tx),
    cancel(scope, reason, tx) {
      if (reason === 'run_stopped' && 'runId' in scope) grants.endTurn(scope.runId, tx);
      return cancelPending(ctx, scope, reason, tx);
    },
    takeLostRetries: (tx) => grants.takeLostRetries(tx),
    start() {
      const expired = expireDue(ctx);
      timer.arm();
      return expired;
    },
    stop: timer.stop,
    retryApprovalId: grants.retryApprovalId,
    consumeRuntimeRetry: grants.consume,
    consumeRetryGrant: (runId, call, decision) => grants.consume(runId, call, decision) !== null,
    endTurn: (runId) => grants.endTurn(runId),
    reraiseBeforeTurn(runId, tx) {
      const id = reraiseBeforeTurn(ctx, grants, runId, tx);
      if (id !== undefined) tx.afterCommit(timer.arm);
      return id;
    },
  };
}
