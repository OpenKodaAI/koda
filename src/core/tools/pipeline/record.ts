import type { WriteTx } from '../../db';
import type { Decision } from '../../guardrails';
import type { SecretRedactor } from '../../secrets';
import type { ToolApprovals, ToolCallRequest, ToolSessionLog } from '../ports';
import { endCall, event, insertCall, setStatus } from './calls';
import { approvalKindFor } from './decision-facts';
import type { PreparedCall } from './prepare';

/** The rows and events written before a call can start (L08 §5.3 steps 1–5, §3.4). */

export function denialCode(tool: string, reasons: readonly string[]) {
  if (!reasons.includes('storage_full')) return 'guardrail.denied';
  return tool === 'create_artifact' ? 'storage.quota_exceeded' : 'guardrail.storage_full';
}

export function denial(tool: string, reasons: readonly string[]) {
  const errorCode = denialCode(tool, reasons);
  return {
    status: 'denied' as const,
    errorCode,
    modelResult: `Error ${errorCode}: ${reasons.join(', ') || 'denied'}`,
  };
}

export function recordDenied(
  log: ToolSessionLog,
  tx: WriteTx,
  call: ToolCallRequest,
  reasonCodes: readonly string[],
  now: number,
) {
  const result = denial(call.toolName, reasonCodes);
  setStatus(log, tx, call.stepId, 'denied', now, { error_code: result.errorCode });
  log.recordResult?.(tx, call.stepId, result.modelResult);
  event(log, tx, call, 'tool.denied', { stepId: call.stepId, runId: call.runId, reasonCodes });
}

/** A call that never ran: unknown tool, invalid input, a stray `secret://`, or the 17th call. */
export function recordFailed(
  log: ToolSessionLog,
  tx: WriteTx,
  call: ToolCallRequest,
  f: { argsJson: string; argsDigest: string; errorCode: string; text: string; now: number },
) {
  insertCall(log, tx, {
    request: call,
    argsJson: f.argsJson,
    argsDigest: f.argsDigest,
    classes: [],
    unknownClass: false,
    target: null,
    viewKind: 'tool',
    now: f.now,
  });
  endCall(
    log,
    tx,
    call.stepId,
    {
      status: 'failed',
      errorCode: f.errorCode,
      preview: f.text.slice(0, 2000),
      resultBlob: null,
      resultBytes: null,
      truncated: false,
      lostBytes: null,
      untrusted: false,
      added: null,
      removed: null,
      exitCode: null,
      viewKind: null,
    },
    f.now,
  );
  log.recordResult?.(tx, call.stepId, f.text);
  event(log, tx, call, 'tool.failed', {
    stepId: call.stepId,
    runId: call.runId,
    errorCode: f.errorCode,
  });
}

/**
 * Steps 4–5 in one transaction: the `pending` row, `tool.requested`, the decision, the approval
 * (`always-allow` is not offered for `spend` or while the session is tainted, L09 §5.15), then
 * `tool.decided` and `tool.denied` or `awaiting_approval`. Returns the approval id, if any.
 */
/**
 * G decides on the exact input (adv-m3 round 2 N1), so its card rows and rule proposal may hold
 * what the stored args redact: the rows are redacted here, and a proposal the redactor would
 * change is not offered (a rule must match the exact line, and must not store a secret).
 */
function shown(redactor: SecretRedactor, decision: Decision) {
  const details = decision.details ?? { rows: [], external: false, global: false };
  const rows = details.rows.map((row) => ({ ...row, value: redactor.redact(row.value).text }));
  const proposed = decision.proposedRule ?? null;
  const json = proposed === null ? '' : JSON.stringify(proposed);
  const clean = proposed === null || redactor.redact(json).text === json;
  return { details: { ...details, rows }, proposedRule: clean ? proposed : null, clean };
}

export function recordDecision(
  deps: { log: ToolSessionLog; approvals: ToolApprovals; redactor: SecretRedactor },
  tx: WriteTx,
  call: ToolCallRequest,
  prepared: Omit<
    PreparedCall,
    'spec' | 'kind' | 'input' | 'canonicalArgs' | 'facts' | 'timeoutMs'
  > & { spec: Pick<PreparedCall['spec'], 'name'> },
  decision: Decision,
  now: number,
  retryOf: string | null = null,
): string | null {
  const { log } = deps;
  insertCall(log, tx, {
    request: call,
    argsJson: prepared.argsJson,
    argsDigest: prepared.argsDigest,
    classes: prepared.classes,
    accountId: prepared.operation?.accountId ?? prepared.dynamic?.accountId ?? null,
    unknownClass: prepared.unknownSet !== null,
    target: prepared.target,
    viewKind: prepared.viewKind,
    now,
  });
  const reasonCodes = [...decision.reasonCodes];
  tx.conn
    .prepare(
      'update tool_calls set decision = ?, decision_reason = ?, approval_id = ? where step_id = ?',
    )
    .run(decision.decision, reasonCodes[0] ?? null, retryOf, call.stepId);
  let approvalId: string | null = null;
  if (decision.decision === 'ask' && !prepared.proposing) {
    // §5.8.1: the kind follows the reasons; only `tool` approvals ever offer "Always allow".
    const kind = approvalKindFor(reasonCodes);
    const card = shown(deps.redactor, decision);
    const always =
      kind === 'tool' &&
      (!prepared.operation || decision.alwaysOffered === true) &&
      !prepared.classes.includes('spend') &&
      decision.taint !== 'tainted' &&
      card.clean;
    approvalId = deps.approvals.raise(
      {
        kind,
        ...(call.app ? { mcpApp: true as const } : {}),
        runId: call.runId,
        stepId: call.stepId,
        details: card.details,
        options: always ? ['allow-once', 'always-allow', 'deny'] : ['allow-once', 'deny'],
        reasonCodes,
        toolName: prepared.spec.name,
        classes: prepared.classes,
        target: prepared.target,
        // G decides whether "Always allow" is offered and which rule it creates (§5.2, §5.8.2).
        alwaysOffered: always && (decision.alwaysOffered ?? false),
        proposedRule: card.proposedRule,
        ...(decision.sessionOffered ? { sessionOffered: true } : {}),
      },
      tx,
    ).approvalId;
  }
  event(log, tx, call, 'tool.decided', {
    stepId: call.stepId,
    runId: call.runId,
    decision: decision.decision,
    reasonCodes,
    ...(approvalId || retryOf ? { approvalId: approvalId ?? retryOf } : {}),
  });
  if (decision.decision === 'deny') {
    recordDenied(log, tx, call, reasonCodes, now);
  } else if (approvalId) {
    setStatus(log, tx, call.stepId, 'awaiting_approval', now, { approval_id: approvalId });
  }
  return approvalId;
}
