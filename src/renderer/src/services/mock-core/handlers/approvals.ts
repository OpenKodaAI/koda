import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import { fail, optionalKey, result, str } from '../kernel';
import { saveRule } from './rules';
import type { MockContext, MockHandlers } from './types';

/** `approvals.answer` (L09 §5.8): resumes the scripted run that asked. */
function answer(input: Record<string, unknown>, ctx: MockContext) {
  const id = str(input, 'approvalId');
  // A click of the person, while an agent has the screen (L23 §5.7).
  if (
    ctx.sim.approvals.get(id).state === 'pending' &&
    ctx.state.computer.controlled() &&
    typeof input.clickAt !== 'number'
  )
    fail('approval.injected_input', id);
  const { approval, changed } = ctx.sim.approvals.answer(
    id,
    str(input, 'answer') as ApprovalAnswer,
    (rule) =>
      ctx.state.vault.state === 'unlocked'
        ? saveRule(ctx, rule, undefined, 'approval').value.id
        : null,
  );
  if (changed && approval.blocking && approval.runId)
    ctx.sim.runs.player(approval.runId)?.answered(approval);
  return result({ ...approval, ruleCreated: approval.ruleId !== null }, ctx.kernel.head);
}

function expired(action: 'retry' | 'continueWithout') {
  return (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), `approvals.${action}`, () => {
      const { approvals, runs, sessions } = ctx.sim;
      const approval = approvals.get(str(input, 'approvalId'));
      if (approval.state !== 'expired' || !approval.runId)
        fail('approval.not_expired', approval.id);
      if (runs.killSwitch) fail('guardrail.killed');
      const pending = approvals.pendingFor(approval.runId);
      if (action === 'retry' && pending?.stepId === approval.stepId)
        return result(pending, ctx.kernel.head);
      const { run } = sessions.run(approval.runId);
      if (run.state !== 'held' || run.holdReason !== 'approval-expired')
        fail('approval.not_expired', approval.id);
      const value = runs.player(run.id)?.resolveExpiry(approval, action);
      if (!value) fail('approval.not_expired', approval.id);
      return result(value, ctx.kernel.head);
    });
}

export const approvalHandlers: MockHandlers = {
  'approvals.list': (input, ctx) => {
    const state = typeof input.state === 'string' ? input.state : 'pending';
    const items = ctx.sim.approvals
      .list()
      .filter(
        (row) =>
          row.state === state &&
          (input.kind === undefined || row.kind === input.kind) &&
          (input.sessionId === undefined || row.sessionId === input.sessionId),
      );
    return { items: items.slice(0, 200), nextCursor: null };
  },
  'approvals.get': (input, ctx) => ctx.sim.approvals.get(str(input, 'approvalId')),
  // Idempotent per (approvalId, answer) without a key too (L09 AC 15).
  'approvals.answer': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'approvals.answer', () => answer(input, ctx)),
  'approvals.retry': expired('retry'),
  'approvals.continueWithout': expired('continueWithout'),
};
