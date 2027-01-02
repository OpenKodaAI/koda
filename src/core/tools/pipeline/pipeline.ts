import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import type { Db } from '../../db';
import type { Decision, KillSwitch } from '../../guardrails';
import type { FaultPoints } from '../../kernel/faults';
import type { Clock, RandomSource, IdGenerator } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type {
  DynamicToolSource,
  ReplayArgs,
  ToolApprovals,
  ToolArgsSealer,
  ToolCallOutcome,
  ToolCallRequest,
  ToolGuardrails,
  ToolPipeline,
  ToolScope,
  ToolScopes,
  ToolSessionLog,
  ToolTaint,
} from '../ports';
import type { Registry } from '../registry/registry';
import type { ResultStore } from '../result-store/result-store';
import { operationDeliveries, bindOperation } from './operations';
import { createHeldCalls, type HeldCalls } from './held';
import { event, readCall, setStatus, type CallRow } from './calls';
import { conclude, markUnknown, type ConcludeDeps } from './conclude';
import { createInFlight, executeCall, touchKeys } from './execute';
import { asKodaError, KodaError } from '../../kernel';
import { nativeSearch, attachSearch, type SearchDelivery } from './native-search';
import type { NativeSearch } from '../../provider-net';
import {
  bindingError,
  decisionInput,
  prepareCall,
  proposalCall,
  replayBinding,
  type PreparedCall,
} from './prepare';
import { denial, recordDecision, recordDenied, recordFailed } from './record';
import { createReplayStore } from './replay';
import { assertReplayIdentity, createReplayRuns } from './replay-runs';
import { touchLoaded } from '../meta/tool-search';
import { recoverInterrupted, resolveUnknown, type Resolution } from './resolve';
import { runStep } from './step';
import { runtimeCalls } from './runtime';
import { storedModelResult } from './stored-result';

/** The call pipeline of L08 §5.3 (steps 1–8) and the call state machine of §4.1. */

export interface PipelineDeps {
  dynamic?: DynamicToolSource;
  ids?: IdGenerator;
  db: Db;
  clock: Clock;
  random: RandomSource;
  faults: FaultPoints;
  registry: Registry;
  log: ToolSessionLog;
  guardrails: ToolGuardrails;
  approvals: ToolApprovals;
  taint: ToolTaint;
  killSwitch: KillSwitch;
  scopes: ToolScopes;
  results: ResultStore;
  redactor: SecretRedactor;
  /** Seals the exact args of a replayable call (L08 §5.6 "Replay"); none: kept in memory. */
  sealer?: ToolArgsSealer | undefined;
  /** The arguments of a call that waits for the desktop of this host. */
  heldArgs?: ((stepId: string) => unknown) | undefined;
  /**
   * A's identical-call rule (L09 §5.12, AC 29): `repeated_call` returns `guardrail.repeated_call`
   * unexecuted; `loop_detected` returns `limit.reached` unexecuted and the driver fails the run.
   */
  /** Absent (unit tests): calls start whatever the run's state. */
  runGate?: RunGate | undefined;
  limits?: {
    beforeToolCall(
      runId: string,
      call: { toolName: string; argsDigest: string },
    ): { kind: 'ok' | 'repeated_call' | 'loop_detected' | 'approval' };
    /** How long the run has waited for the person, which no time limit of a call counts. */
    waitedMs?(runId: string): number;
  };
}

/**
 * L06 rows 10, 17–23 (adv-m3 r2 N1): no call of a run that is not `running` starts. The gate waits
 * until the run is `running` again (`running`), terminal (`ended`) or the call's signal aborts. The
 * turn of a CLI that waits for an answer to another call counts as `running` (L05 §5.6).
 */
export interface RunGate {
  untilRunning(runId: string, signal: AbortSignal): Promise<'running' | 'ended' | 'aborted'>;
}

/** The call waits for its answer, and so does its run. */
const HELD: ToolCallOutcome = { status: 'running', modelResult: '', errorCode: null };

type RuntimeCalls = ReturnType<typeof runtimeCalls>;
export interface Pipeline extends ToolPipeline {
  runRuntime: RuntimeCalls['runRuntime'];
  runtimePermission: RuntimeCalls['permission'];
  runtimeStatus: RuntimeCalls['transition'];
  search: NativeSearch;
  /** One step's calls in emission order (parallel reads, at most 16 calls; core6#8). */
  runStep(calls: readonly ToolCallRequest[], signal: AbortSignal): Promise<ToolCallOutcome[]>;
  /** `outcome_unknown` answered `happened` or `skip` (A calls it with the answer). */
  resolveUnknown(stepId: string, answer: Resolution): ToolCallOutcome;
  /** `run_again`: the same step id and idempotency key, only while the run is non-terminal. */
  runAgain(call: ToolCallRequest, signal: AbortSignal): Promise<ToolCallOutcome>;
  /**
   * Finishes the calls that the run was held for (L06 row 31b). The same call goes on with its name,
   * so its owner returns the answer that came. False while one still has none.
   */
  continueHeld: HeldCalls;
  /** Boot (V): open calls found `running` become `unknown` (any set) or `failed`. */
  recoverInterrupted(): { stepId: string; status: 'unknown' | 'failed' }[];
  /**
   * The exact args of a recorded call (`run_again`, Retry, a Retry's fresh `decide`; adv-m3
   * round 2 tools N7): unsealed and checked against `args_digest`, never the redacted copy.
   */
  replayArgs(stepId: string): ReplayArgs;
}

export function createToolPipeline(deps: PipelineDeps): Pipeline {
  const replay = createReplayStore(deps);
  const liveApps = new Set<string>();
  const cd: ConcludeDeps = { ...deps, replayable: (stepId) => replay.available(stepId) };
  // Executors that outlived their abort (adv-m3 tools #10): `run_again` waits for them.
  const inFlight = createInFlight();
  const ctxFor = (call: ToolCallRequest, scope: ToolScope, signal: AbortSignal) => ({
    runId: call.runId,
    stepId: call.stepId,
    sessionId: call.sessionId,
    agentId: call.agentId,
    signal,
    scope,
    clock: deps.clock,
    emitOutput: () => undefined,
  });

  const runtime = runtimeCalls(deps, (call, signal) => runOne(call, signal));
  const runStatus = deps.db.conn.prepare('select status from runs where id = ?').pluck();

  function beforeDispatch(
    call: ToolCallRequest,
    prepared: PreparedCall,
    urls: readonly string[] = [],
  ) {
    if (!prepared.dynamic && !prepared.operation && !runtime.owner(call.stepId)) return null;
    const input = decisionInput(call, prepared);
    const { facts } = prepared;
    const current = deps.guardrails.decide({
      ...input,
      ...(urls.length > 0 ? { facts: { ...facts, urls: [...(facts?.urls ?? []), ...urls] } } : {}),
      dispatchRecheck: true,
    });
    if (current.decision === 'deny') return current.reasonCodes;
    if (!runtime.valid(input, prepared, current)) return ['not_exposed'] as const;
    if (current.decision === 'ask' && !call.retry && !readCall(deps.db, call.stepId)?.approval_id)
      return current.reasonCodes;
    return null;
  }

  async function start(
    call: ToolCallRequest,
    prepared: PreparedCall,
    scope: ToolScope,
    signal: AbortSignal,
    admitted: () => void = () => undefined,
    gated = true,
  ) {
    // A paused, held or waiting run starts no call: it waits here, holding the step's later calls
    // (they launch only once this one is admitted), until the run is `running` again.
    const gate =
      gated && !call.app && deps.runGate
        ? await deps.runGate.untilRunning(call.runId, signal)
        : null;
    if (deps.killSwitch.isEngaged() || signal.aborted || gate === 'ended') {
      admitted();
      const reason = deps.killSwitch.isEngaged() ? 'killed' : 'stop';
      return cancelBeforeStart(call, reason);
    }
    // A hung executor of an earlier call on the same path or target (its abort grace over) is
    // never overlapped: wait for it, bounded by this call's timeout, else fail (round 2 #10).
    const busy = inFlight.touching(touchKeys(prepared));
    if (busy && !(await settledWithin(busy, prepared.timeoutMs))) {
      admitted();
      return failBusy(call, prepared);
    }
    const refusal = beforeDispatch(call, prepared);
    if (refusal) return denyAnswered(call, 'deny', signal, admitted, refusal);
    const write = prepared.unknownSet
      ? deps.db.writeDurable.bind(deps.db)
      : deps.db.write.bind(deps.db);
    write((tx) => {
      setStatus(deps.log, tx, call.stepId, 'running', deps.clock.now());
      touchLoaded(tx, call.sessionId, prepared.spec.name, deps.clock.now());
      event(deps.log, tx, call, 'tool.started', {
        stepId: call.stepId,
        runId: call.runId,
        idempotencyKey: call.stepId,
        activityKey: prepared.spec.view.activityKey,
      });
    });
    admitted();
    deps.faults.hit('tool.afterStarted');
    const dispatch = bindOperation(
      deps,
      call,
      prepared,
      (urls) => beforeDispatch(call, prepared, urls) !== null,
    );
    const outcome = await executeCall({ ...deps, inFlight }, call, dispatch, scope, signal);
    deps.faults.hit('tool.beforeFinished');
    if (outcome.kind === 'result' && outcome.result.held) return HELD;
    return conclude(cd, call, prepared, scope, outcome);
  }

  function cancelBeforeStart(call: ToolCallRequest, reason: 'killed' | 'stop'): ToolCallOutcome {
    const text = `Cancelled (${reason}).`;
    deps.db.write((tx) => {
      deps.log.recordResult?.(tx, call.stepId, text);
      setStatus(deps.log, tx, call.stepId, 'cancelled', deps.clock.now(), {
        error_code: reason === 'killed' ? 'guardrail.killed' : null,
      });
      event(deps.log, tx, call, 'tool.cancelled', {
        stepId: call.stepId,
        runId: call.runId,
        reason,
      });
    });
    return {
      status: 'cancelled',
      errorCode: reason === 'killed' ? 'guardrail.killed' : 'run.user_stopped',
      modelResult: text,
    };
  }

  async function settledWithin(busy: Promise<void>, ms: number): Promise<boolean> {
    let cancel: (() => void) | undefined;
    const bound = new Promise<false>((resolve) => {
      cancel = deps.clock.setTimer(ms, () => resolve(false));
    });
    const done = await Promise.race([busy.then(() => true as const), bound]);
    cancel?.();
    return done;
  }

  function failBusy(call: ToolCallRequest, prepared: PreparedCall): ToolCallOutcome {
    const seconds = Math.round(prepared.timeoutMs / 1000);
    const text = `Error tool.timeout: an earlier call on the same target is still running after ${seconds} s; this call did not run. Re-check its state before retrying.`;
    deps.db.write((tx) => {
      setStatus(deps.log, tx, call.stepId, 'failed', deps.clock.now(), {
        error_code: 'tool.timeout',
        result_preview: text,
      });
      deps.log.recordResult?.(tx, call.stepId, text);
      event(deps.log, tx, call, 'tool.failed', {
        stepId: call.stepId,
        runId: call.runId,
        errorCode: 'tool.timeout',
      });
    });
    return { status: 'failed', modelResult: text, errorCode: 'tool.timeout' };
  }

  // A late answer must never re-open a cancelled or replaced step.
  const waitingFrame = deps.db.conn.prepare(`select 1 from tool_calls
    where step_id=? and approval_id=? and view_kind='mcp-app' and status='awaiting_approval'`);

  async function frameApproval(
    call: ToolCallRequest,
    approvalId: string,
    signal: AbortSignal,
    admitted?: () => void,
  ) {
    let exact: ReplayArgs;
    liveApps.add(call.stepId);
    try {
      const answer = await deps.approvals.wait(approvalId, signal);
      if (!waitingFrame.get(call.stepId, approvalId)) {
        admitted?.();
        return { status: 'cancelled' as const, modelResult: '', errorCode: 'mcp.app_disabled' };
      }
      if (answer !== 'allow-once' && answer !== 'always-allow')
        return denyAnswered(call, answer, signal, admitted);
      exact = replay.read(call.stepId);
    } finally {
      liveApps.delete(call.stepId);
      replay.discard(call.stepId);
    }
    return runApproved(call, signal, admitted, exact);
  }

  async function afterApproval(
    call: ToolCallRequest,
    approvalId: string,
    signal: AbortSignal,
    admitted?: () => void,
  ) {
    if (call.app) return frameApproval(call, approvalId, signal, admitted);
    const answer: ApprovalAnswer | 'expired' | 'cancelled' = await deps.approvals.wait(
      approvalId,
      signal,
    );
    if (answer === 'allow-once' || answer === 'always-allow') {
      // L06 rows 10, 23 (adv-m3 engine #7, r2 N1): an answer that left the run paused or held
      // runs nothing now. The call waits in `start` until the run is `running` again; a quit
      // meanwhile leaves it `awaiting_approval` with its answered approval for the next start.
      if (deps.runGate) {
        const gate = await deps.runGate.untilRunning(call.runId, signal);
        if (gate === 'aborted' && (signal.reason === 'quit' || signal.reason === 'drain')) {
          admitted?.();
          return { status: 'awaiting_approval' as const, modelResult: '', errorCode: null };
        }
      } else if (runStatus.get(call.runId) !== 'running') {
        admitted?.();
        return { status: 'awaiting_approval' as const, modelResult: '', errorCode: null };
      }
      return runApproved(call, signal, admitted);
    }
    return denyAnswered(call, answer, signal, admitted);
  }

  /** The call after an answer that did not allow it: denied, expired or cancelled. */
  function denyAnswered(
    call: ToolCallRequest,
    answer: ApprovalAnswer | 'expired' | 'cancelled',
    signal: AbortSignal,
    admitted?: () => void,
    reasons?: readonly ReasonCode[],
  ): ToolCallOutcome {
    admitted?.();
    if (
      !call.app &&
      answer === 'cancelled' &&
      (signal.reason === 'quit' || signal.reason === 'drain')
    ) {
      // Quit or drain: the approval and the row survive the restart (L08 AC 22).
      return { status: 'awaiting_approval' as const, modelResult: '', errorCode: null };
    }
    if (answer === 'cancelled') return cancelBeforeStart(call, 'stop');
    const reasonCodes = reasons ?? [answer === 'expired' ? 'approval_expired' : 'user_denied'];
    deps.db.write((tx) => recordDenied(deps.log, tx, call, reasonCodes, deps.clock.now()));
    return denial(call.toolName, reasonCodes);
  }

  async function resume(
    row: CallRow,
    call: ToolCallRequest,
    signal: AbortSignal,
    admitted?: () => void,
  ): Promise<ToolCallOutcome> {
    if (row.status === 'awaiting_approval' && row.approval_id) {
      if (call.app || row.view_kind === 'mcp-app') throw new KodaError('mcp.app_disabled');
      assertReplayIdentity(row, call);
      return afterApproval(call, row.approval_id, signal, admitted);
    }
    if (
      deps.registry.spec(row.tool_name)?.operation ||
      deps.registry.spec(call.toolName)?.operation
    )
      assertReplayIdentity(row, call);
    admitted?.();
    // Rebuilt as the model first got it: truncated and enveloped (adv-m3 tools #15).
    return {
      status: row.status,
      modelResult: deps.log.recordedResult?.(row.step_id) ?? (await storedModelResult(deps, row)),
      errorCode: row.error_code,
    };
  }

  function admitRoute(call: ToolCallRequest, prepared: PreparedCall, current: Decision): Decision {
    if (current.decision === 'deny') return current;
    if (prepared.dynamic?.binding !== null)
      return call.retry && current.decision === 'ask' ? { ...current, decision: 'allow' } : current;
    return {
      ...current,
      decision: 'deny',
      reasonCodes: ['not_exposed'],
      ruleId: null,
      details: null,
    };
  }

  function checkRetry(call: ToolCallRequest, prepared: PreparedCall) {
    const retry = call.retry;
    if (!retry) return;
    const original = readCall(deps.db, retry.from);
    assertReplayIdentity(original, call);
    if (call.stepId !== retry.stepId || original.args_digest !== prepared.argsDigest)
      return 'run.invalid_transition';
    return bindingError(prepared, retry.binding);
  }

  function checkLimit(call: ToolCallRequest, prepared: PreparedCall) {
    // A gesture is a separate action. The producing model loop can already have ended.
    if (call.app) {
      call.app.check();
      return undefined;
    }
    return deps.limits?.beforeToolCall(call.runId, {
      toolName: prepared.spec.name,
      argsDigest: prepared.argsDigest,
    }).kind;
  }

  const once = operationDeliveries(deps);
  function runOne(
    call: ToolCallRequest,
    signal: AbortSignal,
    admitted?: () => void,
    search?: SearchDelivery,
  ) {
    if (!deps.registry.spec(call.toolName)?.operation) return begin(call, signal, admitted, search);
    return once(call, () => begin(call, signal, admitted, search), admitted);
  }

  async function begin(
    call: ToolCallRequest,
    signal: AbortSignal,
    admitted?: () => void,
    search?: SearchDelivery,
  ): Promise<ToolCallOutcome> {
    const existing = readCall(deps.db, call.stepId);
    if (existing) return resume(existing, call, signal, admitted);
    const scope = await deps.scopes.forRun(call.runId, call.sessionId, call.agentId, signal);
    const prepared = await prepareCall(deps, call, ctxFor(call, scope, signal));
    const now = deps.clock.now();
    const fail = (errorCode: string, text: string): ToolCallOutcome => {
      admitted?.();
      deps.db.write((tx) =>
        recordFailed(deps.log, tx, call, { ...prepared, errorCode, text, now }),
      );
      return { status: 'failed', modelResult: text, errorCode };
    };
    if (prepared.kind === 'rejected') return fail(prepared.errorCode, prepared.modelText);
    const retryError = checkRetry(call, prepared);
    if (retryError) return fail(retryError, 'Error ' + retryError);
    const limit = checkLimit(call, prepared);
    if (limit === 'repeated_call' || limit === 'loop_detected') {
      const errorCode = limit === 'repeated_call' ? 'guardrail.repeated_call' : 'limit.reached';
      const text =
        limit === 'repeated_call'
          ? 'Error guardrail.repeated_call: the same call ran too many times in a row; this call did not run.'
          : 'Error limit.reached: loop_detected; this call did not run.';
      return fail(errorCode, text);
    }
    const input = decisionInput(call, prepared);
    const route = admitRoute(call, prepared, deps.guardrails.decide(input));
    const retryOf = runtime.retry(input, route, prepared);
    const decision: Decision = retryOf ? { ...route, decision: 'allow' } : route;
    // A provider result cannot be deferred to an approval or retried as a local action.
    if (search && decision.decision === 'ask') throw new KodaError('guardrail.denied');
    const dispatch = search ? attachSearch(prepared, search) : proposalCall(prepared, decision);
    const approvalId = deps.db.write((tx) => {
      const id = recordDecision(deps, tx, call, dispatch, decision, now, retryOf);
      deps.guardrails.recordDecision(tx, input, decision, id ?? retryOf);
      // A call that may be replayed keeps its exact args sealed (L08 §5.6 "Replay", N7).
      if (
        id !== null ||
        (!call.app && decision.decision !== 'deny' && prepared.unknownSet !== null)
      ) {
        replay.sweep(tx, liveApps);
        replay.keep(
          tx,
          call.stepId,
          call.args,
          prepared.argsJson,
          replayBinding(prepared) ?? undefined,
        );
      }
      return id;
    });
    if (decision.decision === 'deny') {
      admitted?.();
      return denial(call.toolName, decision.reasonCodes);
    }
    runtime.raised(call.stepId, approvalId);
    if (approvalId !== null) return afterApproval(call, approvalId, signal, admitted);
    return start(call, dispatch, scope, signal, admitted);
  }

  const { runAgain, runApproved } = createReplayRuns({
    deps,
    replay,
    inFlight,
    ctxFor,
    start,
    denyAnswered,
  });

  return {
    runRuntime: runtime.runRuntime,
    runtimePermission: runtime.permission,
    runtimeStatus: runtime.transition,
    search: nativeSearch(deps, (call, signal, delivery) =>
      runOne(call, signal, undefined, delivery),
    ),
    run: (call, signal) => runOne(call, signal),
    runStep: (calls, signal) => runStep({ ...deps, runOne }, calls, signal),
    resolveUnknown: (stepId, answer) => resolveUnknown(deps, stepId, answer),
    async runAgain(call, signal) {
      assertReplayIdentity(readCall(deps.db, call.stepId), call);
      try {
        return await runAgain(call, signal);
      } catch (error) {
        // Never only a log line (N7): the call stays `unknown` and the user is asked again, with
        // why the run did not happen on the card.
        const row = readCall(deps.db, call.stepId);
        if (row?.status !== 'unknown') throw error;
        return markUnknown(cd, call, 'koda', asKodaError(error).code);
      }
    },
    continueHeld: createHeldCalls({
      ...deps,
      replay,
      ctxFor,
      execute: (call, prepared, scope, signal) =>
        executeCall({ ...deps, inFlight }, call, prepared, scope, signal),
      conclude: (call, prepared, scope, outcome) => conclude(cd, call, prepared, scope, outcome),
    }),
    replayArgs: (stepId) => replay.read(stepId),
    recoverInterrupted: () => {
      deps.db.write((tx) => replay.sweep(tx));
      return recoverInterrupted(deps, (call, executor) => markUnknown(cd, call, executor));
    },
  };
}
