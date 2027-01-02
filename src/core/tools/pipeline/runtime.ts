import type { RuntimeToolView } from '@koda/contracts/entities/runtime';
import type { Decision, DecisionInput } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ToolCallRequest, ToolCallOutcome } from '../ports';
import { sha256 } from '../registry/definition';
import { canonicalJson, event, readCall, setStatus } from './calls';
import { markUnknown } from './conclude';
import type { PipelineDeps } from './pipeline';
import type { PreparedCall } from './prepare';
import { recordDecision, recordDenied } from './record';
import { stripAnsi } from '../truncate/truncate';
import { unknownSetOf } from './unknown';

export interface RuntimeAuthority {
  /** Stable across a resume only for the same host, credential and workspace. */
  scope: string;
  active(): boolean;
  retry(input: DecisionInput, decision: Decision): string | null;
}
type RuntimeStatus = 'running' | 'denied' | 'failed' | 'done' | 'cancelled';
type Owner = { authority: RuntimeAuthority; decision?: Decision; binding?: string };
type Run = (call: ToolCallRequest, signal: AbortSignal) => Promise<ToolCallOutcome>;

function fingerprint(scope: string, input: DecisionInput, prepared?: PreparedCall) {
  const { stepId: _step, args: _args, dispatchRecheck: _check, ...facts } = input;
  if (!prepared) return sha256(canonicalJson(['runtime', scope, facts]));
  // Include the prepared operation, definition and route, even when the visible inputs agree.
  const {
    spec: _spec,
    input: _input,
    onFinish: _onFinish,
    proposing: _proposal,
    operation: native,
    ...operation
  } = prepared;
  return sha256(canonicalJson(['koda', scope, facts, operation, native?.binding ?? null]));
}

export function runtimeCalls(deps: PipelineDeps, run: Run) {
  const owners = new Map<string, Owner>();
  const bindings = new Map<string, string>();
  function remember(id: string | null, binding: string) {
    if (!id) return;
    bindings.set(id, binding);
    // Eviction only costs a fresh approval. A digest cannot authorize anything on its own.
    if (bindings.size > 1024) {
      const oldest = bindings.keys().next();
      if (!oldest.done) bindings.delete(oldest.value);
    }
  }
  function authorize(
    owner: Owner,
    input: DecisionInput,
    decision: Decision,
    prepared?: PreparedCall,
  ) {
    if (!owner.authority.active()) throw new KodaError('runtime.blocked_by_policy');
    owner.decision = decision;
    owner.binding = fingerprint(owner.authority.scope, input, prepared);
    const id = owner.authority.retry(input, decision);
    if (id === null) return null;
    const binding = bindings.get(id);
    bindings.delete(id);
    return decision.decision === 'ask' && binding === owner.binding ? id : null;
  }
  function permission(
    authority: RuntimeAuthority,
    input: DecisionInput,
    decision: Decision,
    callId: string,
    view: RuntimeToolView = { kind: 'tool', name: input.toolName, target: null },
  ) {
    const call: ToolCallRequest = {
      runId: input.runId,
      stepId: input.stepId,
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: input.toolName,
      args: {},
      providerCallId: sha256(canonicalJson([input.runId, callId])),
    };
    const owner: Owner = { authority };
    const retry = authorize(owner, input, decision);
    const effective: Decision = retry ? { ...decision, decision: 'allow' } : decision;
    const approvalId = deps.db.write((tx) => {
      const id = recordDecision(
        deps,
        tx,
        call,
        {
          classes: [...input.classes],
          spec: { name: input.toolName },
          unknownSet: unknownSetOf(input.classes, { processSet: false }),
          argsJson: '{}',
          argsDigest: input.argsDigest,
          viewKind: view.kind,
          target: view.target && deps.redactor.redact(view.target).text.slice(0, 512),
        },
        effective,
        deps.clock.now(),
        retry,
      );
      tx.conn.prepare("update tool_calls set executor='runtime' where step_id=?").run(call.stepId);
      deps.guardrails.recordDecision(tx, input, effective, id ?? retry);
      return id;
    });
    if (owner.binding) remember(approvalId, owner.binding);
    return { call, approvalId, retry };
  }

  const answered = deps.db.conn.prepare(`select 1 from approvals
    where id=? and step_id=? and run_id=? and blocking=1 and state='answered'
    and answer in ('allow-once','always-allow')`);
  /** `said`: the reason of a refusal, or the words of a tool that failed, which nobody may trust. */
  function transition(call: ToolCallRequest, status: RuntimeStatus, said?: string) {
    const row = readCall(deps.db, call.stepId);
    if (
      !row ||
      row.executor !== 'runtime' ||
      row.run_id !== call.runId ||
      row.session_id !== call.sessionId ||
      row.agent_id !== call.agentId
    )
      return false;
    const before = status === 'running' || status === 'denied';
    if (
      before
        ? row.status !== 'pending' && row.status !== 'awaiting_approval'
        : row.status !== 'running'
    )
      return false;
    if (
      status === 'running' &&
      row.status === 'awaiting_approval' &&
      !answered.get(row.approval_id, call.stepId, call.runId)
    )
      return false;
    if (status === 'cancelled' && row.unknown_class) {
      markUnknown(deps, call, 'runtime');
      return true;
    }
    const { log } = deps;
    const now = deps.clock.now();
    const common = { stepId: call.stepId, runId: call.runId };
    deps.db.writeDurable((tx) => {
      if (status === 'denied') return recordDenied(log, tx, call, [said ?? 'not_exposed'], now);
      const errorCode = 'runtime.tool_failed';
      const preview = said && deps.redactor.redact(stripAnsi(said)).text.slice(0, 2000);
      setStatus(
        log,
        tx,
        call.stepId,
        status,
        now,
        status === 'failed'
          ? {
              error_code: errorCode,
              ...(preview
                ? {
                    result_preview: preview,
                    result_bytes: Buffer.byteLength(preview),
                    untrusted: 1,
                  }
                : {}),
            }
          : {},
      );
      switch (status) {
        case 'running':
          event(log, tx, call, 'tool.started', {
            ...common,
            idempotencyKey: call.stepId,
            activityKey: 'tool.activity.running',
          });
          break;
        case 'done':
          event(log, tx, call, 'tool.finished', { ...common, resultBytes: 0, truncated: false });
          break;
        case 'cancelled':
          event(log, tx, call, 'tool.cancelled', { ...common, reason: 'interrupted' });
          break;
        case 'failed':
          event(log, tx, call, 'tool.failed', { ...common, errorCode });
      }
    });
    return true;
  }
  return {
    permission,
    transition,
    async runRuntime(call: ToolCallRequest, signal: AbortSignal, authority: RuntimeAuthority) {
      if (
        call.retry ||
        call.app ||
        owners.has(call.stepId) ||
        readCall(deps.db, call.stepId) ||
        !authority.active() ||
        signal.aborted
      )
        throw new KodaError('runtime.blocked_by_policy');
      owners.set(call.stepId, { authority });
      try {
        return await run(call, signal);
      } finally {
        owners.delete(call.stepId);
      }
    },
    retry(input: DecisionInput, decision: Decision, prepared: PreparedCall) {
      const owner = owners.get(input.stepId);
      return owner ? authorize(owner, input, decision, prepared) : null;
    },
    raised(stepId: string, id: string | null) {
      const binding = owners.get(stepId)?.binding;
      if (binding) remember(id, binding);
    },
    owner(stepId: string) {
      return owners.has(stepId);
    },
    valid(input: DecisionInput, prepared: PreparedCall, current: Decision) {
      const owner = owners.get(input.stepId);
      if (!owner) return true;
      const { decision, authority, binding } = owner;
      if (!authority.active() || binding !== fingerprint(authority.scope, input, prepared))
        return false;
      if (current.decision !== 'ask') return current.decision === 'allow';
      return (
        decision?.decision === 'ask' &&
        current.reasonCodes.every((code) => decision.reasonCodes.includes(code))
      );
    },
  };
}
