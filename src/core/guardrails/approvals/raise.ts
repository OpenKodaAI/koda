import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { ApprovalsContext } from './context';
import { KIND_SPECS, alwaysAllowed, expiresAt, optionsFor } from './kinds';
import type { ApprovalRequest } from './ports';
import { detailsToJson } from './rows';

/** L09 §5.8.2 item 4: at most 8 pending blocking approvals per run. */
export const MAX_PENDING_PER_RUN = 8;

/**
 * Raises an approval in the caller's transaction (§5.8.2 item 1): the row, the session log line
 * `approval.requested`, the stored domain event and the `guardrails` feed row. The tool-call
 * status and the audit row are the pipeline's, in the same transaction.
 *
 * A ninth pending blocking approval of one run is refused `guardrail.denied`
 * (`too_many_approvals`) with no row written; the pipeline returns that error to the model.
 * `always-allow` is offered only on `tool` and `egress`, never in an unattended run, and only when
 * the caller says every reason offers it.
 */
export function raiseApproval(
  ctx: ApprovalsContext,
  input: ApprovalRequest,
  tx: WriteTx,
): { approvalId: string; changeSeq: number } {
  const spec = KIND_SPECS[input.kind];
  const review = input.postCommand && input.kind === 'instructions.write' && input.stepId === null;
  const blocking = spec.blocking && !review && !input.mcpApp && !input.hostCall;
  const facts = input.runId === null ? undefined : ctx.runs.facts(input.runId);
  if (input.runId !== null && !facts) {
    throw new KodaError('run.not_found', { params: { id: input.runId } });
  }
  if (input.kind !== 'remote_call' && !facts) {
    throw new KodaError('core.internal', { detail: `${input.kind} approval without a run` });
  }
  if (facts && blocking && ctx.store.pendingCount(facts.id) >= MAX_PENDING_PER_RUN) {
    throw new KodaError('guardrail.denied', { params: { reason: 'too_many_approvals' } });
  }
  const unattended = facts?.unattended ?? false;
  const requested = new Set(input.options);
  const wantsAlways = input.alwaysOffered ?? requested.has('always-allow');
  const alwaysOffered = wantsAlways && alwaysAllowed(input.kind, unattended);
  // Only the caller knows that a grant is possible, so it is never offered by default (L23 §5.5).
  const sessionOffered = input.sessionOffered === true && !unattended;
  const all = optionsFor(input, {
    alwaysOffered,
    sessionOffered,
    calls: ctx.calls,
    status: facts?.status,
  });
  // The caller may narrow the kind's options (never widen them); an empty result keeps the kind's.
  const narrowed = all.filter(
    (o) => requested.has(o) || o === 'always-allow' || o === 'allow-session',
  );
  const options = requested.size > 0 && narrowed.length > 0 ? narrowed : all;
  const answerableBy = input.answerableBy ?? spec.answerableBy;
  const id = ctx.ids.next('apr');
  const now = ctx.clock.now();
  ctx.store.insert(tx, {
    id,
    kind: input.kind,
    answerableBy,
    blocking,
    runId: facts?.id ?? null,
    sessionId: facts?.sessionId ?? null,
    conversationId: facts?.conversationId ?? null,
    messageId: input.messageId ?? null,
    stepId: input.stepId,
    agentId: facts?.agentId ?? null,
    toolName: input.toolName ?? null,
    classes: JSON.stringify(input.classes ?? []),
    reasonCodes: JSON.stringify(input.reasonCodes),
    target: input.target ?? null,
    subjectRef: input.subjectRef ?? null,
    requestingDeviceId: input.requestingDeviceId ?? null,
    details: detailsToJson(input.details),
    options: JSON.stringify(options),
    alwaysOffered,
    proposedRule: alwaysOffered && input.proposedRule ? JSON.stringify(input.proposedRule) : null,
    unattended,
    requestedAt: now,
    expiresAt: expiresAt(input.kind, unattended, now, ctx.limits()),
  });
  if (facts) {
    ctx.log.append(
      facts.sessionId,
      { type: 'approval.requested', approvalId: id, runId: facts.id },
      tx,
    );
  }
  ctx.emit(tx, 'approval.requested', 'system', {
    approvalId: id,
    kind: input.kind,
    ...(facts ? { runId: facts.id } : {}),
    answerableBy,
  });
  const changeSeq = ctx.touch(tx, id);
  return { approvalId: id, changeSeq };
}
