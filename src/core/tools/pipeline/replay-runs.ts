import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import { asKodaError, KodaError } from '../../kernel';
import type { ReplayArgs, ToolCallOutcome, ToolCallRequest, ToolScope } from '../ports';
import { event, readCall, setStatus, type CallRow } from './calls';
import type { InFlight } from './execute';
import type { PipelineDeps } from './pipeline';
import {
  bindingError,
  decisionInput,
  prepareCall,
  proposalCall,
  type PreparedCall,
} from './prepare';
import type { ReplayStore } from './replay';
import { denialCode } from './record';
import { resolveUnknown } from './resolve';
import type { ToolCtx } from '../registry/spec';

/**
 * The pipeline's replays of a recorded call (L08 §5.6 "Replay"; adv-m3 round 2 tools N7):
 * a live or resumed approval and `run_again` all use the verified arguments and check
 * the current policy before executing. A grant can satisfy an ask but cannot lift a denial.
 */

const NO_SIGNAL = new AbortController().signal;

export interface ReplayRunDeps {
  deps: PipelineDeps;
  replay: ReplayStore;
  inFlight: InFlight;
  ctxFor(call: ToolCallRequest, scope: ToolScope, signal: AbortSignal): ToolCtx;
  start(
    call: ToolCallRequest,
    prepared: PreparedCall,
    scope: ToolScope,
    signal: AbortSignal,
    admitted?: () => void,
    gated?: boolean,
  ): Promise<ToolCallOutcome>;
  denyAnswered(
    call: ToolCallRequest,
    answer: ApprovalAnswer | 'expired' | 'cancelled',
    signal: AbortSignal,
    admitted?: () => void,
    reasons?: readonly ReasonCode[],
  ): ToolCallOutcome;
}

export function assertReplayIdentity(
  row: CallRow | undefined,
  call: ToolCallRequest,
): asserts row is CallRow {
  if (!row) throw new KodaError('tool.call_not_found', { params: { stepId: call.stepId } });
  if (
    row.tool_name !== call.toolName ||
    row.run_id !== call.runId ||
    row.agent_id !== call.agentId ||
    row.session_id !== call.sessionId
  ) {
    throw new KodaError('run.invalid_transition', { detail: 'replay of another call' });
  }
}

export function createReplayRuns(r: ReplayRunDeps) {
  const { deps, replay, inFlight, ctxFor, start, denyAnswered } = r;

  async function prepareReplay(
    call: ToolCallRequest,
    signal: AbortSignal,
    exact = replay.read(call.stepId),
  ) {
    if (exact.kind === 'unavailable') {
      throw new KodaError(exact.code, { params: { reason: 'call_args' } });
    }
    const again = { ...call, args: exact.args };
    const scope = await deps.scopes.forRun(call.runId, call.sessionId, call.agentId, signal);
    const prepared = await prepareCall(deps, again, ctxFor(again, scope, signal));
    if (prepared.kind !== 'ok') throw new KodaError(prepared.errorCode);
    const row = readCall(deps.db, again.stepId);
    assertReplayIdentity(row, again);
    if (row.view_kind === 'mcp-app' && !call.app) throw new KodaError('mcp.app_disabled');
    const mismatch = bindingError(prepared, exact.binding);
    if (mismatch) throw new KodaError(mismatch);
    if (row.args_digest !== prepared.argsDigest) {
      throw new KodaError('run.invalid_transition', { detail: 'replay with other arguments' });
    }
    return { again, scope, prepared };
  }

  async function runAgain(call: ToolCallRequest, signal: AbortSignal): Promise<ToolCallOutcome> {
    const { again, scope, prepared } = await prepareReplay(call, NO_SIGNAL);
    // Never overlap the first execution: wait (bounded by the call's timeout) for it to settle;
    // if it still runs, the user is asked again rather than starting a second one.
    if (inFlight.running(call.stepId)) {
      let cancel: (() => void) | undefined;
      const bound = new Promise<'bound'>((resolve) => {
        cancel = deps.clock.setTimer(prepared.timeoutMs, () => resolve('bound'));
      });
      const waited = await Promise.race([
        inFlight.settled(call.stepId).then(() => 'settled' as const),
        bound,
      ]);
      cancel?.();
      if (waited === 'bound') {
        throw new KodaError('run.invalid_transition', {
          detail: 'the previous execution is still running',
        });
      }
    }
    const current = deps.guardrails.decide(decisionInput(again, prepared));
    if (current.decision === 'deny')
      throw new KodaError(denialCode(again.toolName, current.reasonCodes));
    resolveUnknown(deps, call.stepId, 'run_again');
    // Row 19b permits the explicit replay while a run remains paused or interrupted.
    return start(again, proposalCall(prepared, current), scope, signal, undefined, false);
  }

  async function runApproved(
    call: ToolCallRequest,
    signal: AbortSignal,
    admitted?: () => void,
    exact?: ReplayArgs,
  ): Promise<ToolCallOutcome> {
    let replayed;
    try {
      replayed = await prepareReplay(call, signal, exact);
    } catch (error) {
      admitted?.();
      return failedApproval(call, asKodaError(error).code);
    }
    const { again, scope, prepared } = replayed;
    const current = deps.guardrails.decide(decisionInput(again, prepared));
    if (current.decision === 'deny')
      return denyAnswered(call, 'deny', signal, admitted, current.reasonCodes);
    return start(again, proposalCall(prepared, current), scope, signal, admitted);
  }

  function failedApproval(call: ToolCallRequest, failed: string): ToolCallOutcome {
    const text = `Error ${failed}: the approved call could not be prepared again and did not run.`;
    deps.db.write((tx) => {
      setStatus(deps.log, tx, call.stepId, 'failed', deps.clock.now(), {
        error_code: failed,
        result_preview: text,
      });
      deps.log.recordResult?.(tx, call.stepId, text);
      event(deps.log, tx, call, 'tool.failed', {
        stepId: call.stepId,
        runId: call.runId,
        errorCode: failed,
      });
    });
    return { status: 'failed', modelResult: text, errorCode: failed };
  }

  return { runAgain, runApproved };
}
