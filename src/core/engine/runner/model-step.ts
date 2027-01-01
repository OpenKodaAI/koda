import type { EffortLevel } from '@koda/contracts/entities/common';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import type { RunPurpose } from '../queue/ports';
import { stream, type Progress } from './model-call';
import { adjustedEffort, modelNotice } from './model-notice';
import { KodaError, isKodaError } from '../../kernel';
import type { ToolCallRequest } from '../../tools';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { MessageWriter } from '../runs/ports';
import type { RunnerPorts, RoutedModel } from './ports';
import { finishModelStep, linkUsage, openModelStep } from './step-rows';

/**
 * One model step of a run (L06 §5 with L05 §5.2): assemble (L07 §5.1), open the `steps` row with
 * `step.started` (and the run's first `turn.context`, L07 §5.1.1 item 1) in one transaction, stream
 * the call through the native runtime into the run's agent message, close the step with its
 * ledger row, and hand the reported usage to L07. Each L04 §5.10 retry has a ledger row of
 * its own (attempt in the key).
 */

export interface RunFacts {
  purpose: RunPurpose;
  /** Task, automation and project the ledger rows of the run name (L21 §5.1). */
  work: Pick<
    NonNullable<UsageEventInput['attribution']>,
    'taskId' | 'automationId' | 'automationRunId' | 'projectId'
  >;
  runId: string;
  rootRunId: string;
  parentRunId: string | null;
  sessionId: string;
  conversationId: string;
  agentId: string;
  modelId: string;
  effort: EffortLevel;
  unattended: boolean;
  maxOutputTokens: number | null;
}

export type StepOutcome =
  | { kind: 'calls'; calls: ToolCallRequest[]; initial?: true }
  | { kind: 'final' }
  /** The stream was cut: a steer (the run goes on) or an abort (stop, kill, quit). */
  | { kind: 'cut' }
  /** The budget gate stopped the call before it was made (held, or answered on an approval). */
  | { kind: 'gated' }
  /** The CLI is drained and the lease is free before the driver can park. */
  | { kind: 'budget'; action: 'ask' | 'hold' }
  /**
   * The call failed (after its retries): the step is closed `failed` with its ledger row; the run
   * fails (row 26) or is held (rows 27, 31). `resetAt`: when the provider said its window resets.
   */
  | {
      kind: 'failed';
      error: KodaError;
      resetAt: number | null;
      /** A CLI can execute tools during a failed model step (L04 §5.9). */
      cliAttempt?: { stepId: string; credentialId: string; fileChanged: boolean };
      /** Only a switch discards partial output. A terminal failure keeps it stopped. */
      discardPartial?: (tx: WriteTx) => void;
    };

/** L07 §5.4 default output reserve when the agent sets none. */
const DEFAULT_MAX_OUTPUT = 16_000;

interface Allowed {
  maxOutputTokens?: number;
  settle(left?: number): void;
}

/** A step control whose call is on its way, or none. A retry gives back the last one first. */
interface Held extends StepControl {
  settle(left?: number): void;
}

export interface StepControl {
  model?: RoutedModel;
  signal: AbortSignal;
  /**
   * A's budgets for the call about to be made (L09 §5.13): `false` = do not call now, else go,
   * with the output cap lowered to `maxOutputTokens` (the output clamp, AC 44). The call counts in
   * the budgets until `settle` (R5755).
   */
  gate(estimate: { inputTokens: number; maxOutputTokens: number }): Promise<Allowed | false>;
}

export interface StepDeps {
  ctx: EngineCtx;
  writer: MessageWriter;
  ports: RunnerPorts;
}

function sleep(ctx: EngineCtx, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const cancel = ctx.clock.setTimer(ms, done);
    function done() {
      cancel();
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

/** Each attempt must fit the current budget. A clamp can only lower the previous cap. */
async function gateCall(
  control: StepControl,
  run: RunFacts,
  inputTokens: number,
): Promise<RunFacts | null> {
  if (control.signal.aborted) return null;
  const maxOutputTokens = run.maxOutputTokens ?? DEFAULT_MAX_OUTPUT;
  const decision = await control.gate({ inputTokens, maxOutputTokens });
  if (decision === false || control.signal.aborted) return null;
  const cap = decision.maxOutputTokens ?? maxOutputTokens;
  return cap < maxOutputTokens ? { ...run, maxOutputTokens: cap } : run;
}

async function retryAfterFailure(
  d: StepDeps,
  progress: Progress,
  failure: KodaError,
  attempt: number,
  signal: AbortSignal,
): Promise<boolean> {
  // Terminal finish reasons are not broken streams (L06 §6.3).
  if (signal.aborted || progress.finished) return false;
  const decision = d.ports.retryModel(failure, progress.resetAt, attempt);
  if (decision.kind !== 'retry') return false;
  await sleep(d.ctx, decision.delayMs, signal);
  return !signal.aborted;
}

/** Runs one model step; a provider failure closes the step `failed` and returns `failed`. */
export async function modelStep(
  d: StepDeps,
  run: RunFacts,
  messageId: string,
  control: StepControl,
): Promise<StepOutcome> {
  let own: Allowed | false = false;
  const settle = (left?: number) => {
    if (own) own.settle(left);
  };
  const held: Held = {
    ...control,
    settle,
    async gate(estimate) {
      settle();
      return (own = await control.gate(estimate));
    },
  };
  try {
    return await attempts(d, run, messageId, held);
  } finally {
    // Whatever happened, no call of this step is on its way now.
    settle();
  }
}

async function attempts(
  d: StepDeps,
  run: RunFacts,
  messageId: string,
  control: Held,
): Promise<StepOutcome> {
  const { ctx } = d;
  const { signal } = control;
  const stepId = ctx.ids.next('stp');
  let assembled = await d.ports.assembler.assemble(run.runId, stepId, signal);
  let overflowed = false;
  const allowed = await gateCall(control, run, assembled.estimateTokens);
  if (!allowed) return { kind: 'gated' };
  run = allowed;
  const fromIndex = ctx.db.write((tx) => {
    openModelStep(ctx, tx, {
      runId: run.runId,
      sessionId: run.sessionId,
      stepId,
      messageId,
      effort: control.model ? control.model.effort : run.effort,
    });
    const effective = control.model?.effort;
    if (effective && effective !== run.effort) adjustedEffort(ctx, tx, run, effective);
    if (assembled.fresh) {
      ctx.log.append(tx, run.sessionId, {
        type: 'turn.context',
        principal: 'system',
        runId: run.runId,
        stepId,
        payload: { ...assembled.turnContext },
      });
    }
    return d.writer.endStep(tx, messageId) ?? 0;
  });
  const close = (status: 'done' | 'failed' | 'cancelled', id: string | null, code?: string) => {
    d.ports.context.closed?.(stepId);
    return ctx.db.write((tx) =>
      finishModelStep(ctx, tx, {
        runId: run.runId,
        sessionId: run.sessionId,
        stepId,
        status,
        usageEventId: id,
        errorCode: code ?? null,
        // The step's text is closed into its own blocks, so history can send one assistant
        // message per step, byte-stable from then on (adv-m3 renderer #5).
        blocksEnd: d.writer.endStep(tx, messageId),
      }),
    );
  };
  const discard = (tx: WriteTx) => {
    d.writer.discardAttempt(tx, messageId, fromIndex);
    modelNotice(ctx, tx, run, 'run.notice.model_retry');
  };
  const discardClosed = (tx: WriteTx) => {
    discard(tx);
    // A fallback opens another step. History must not assign the replacement blocks to this one.
    tx.conn.prepare('update steps set blocks_end = ? where id = ?').run(fromIndex, stepId);
  };
  for (let attempt = 0; ; attempt += 1) {
    let result: Awaited<ReturnType<typeof stream>>;
    const progress: Progress = {
      finished: false,
      streamed: false,
      usageEventId: null,
      resetAt: null,
    };
    try {
      result = await stream(
        d,
        run,
        { stepId, messageId, assembled, attempt, model: control.model, settle: control.settle },
        signal,
        progress,
      ).finally(() => control.settle());
    } catch (error) {
      const failure = isKodaError(error)
        ? error
        : new KodaError('core.internal', { detail: 'model step failed' });
      const overflow = failure.code === 'provider.context_overflow';
      if (overflow && !overflowed && !signal.aborted && d.ports.assembler.overflow) {
        overflowed = true;
        ctx.db.write((tx) => {
          linkUsage(ctx, tx, { ...run, stepId, usageEventId: progress.usageEventId });
          if (progress.streamed) discard(tx);
        });
        try {
          assembled = await d.ports.assembler.overflow(run.runId, stepId, signal);
          const retry = await gateCall(control, run, assembled.estimateTokens);
          if (!retry) {
            close('cancelled', null);
            return { kind: 'gated' };
          }
          run = retry;
          d.ports.context.retryStep?.(stepId, assembled.estimateTokens);
          continue;
        } catch (error) {
          close(
            signal.aborted || (isKodaError(error) && error.code === 'context.budget_paused')
              ? 'cancelled'
              : 'failed',
            null,
            isKodaError(error) ? error.code : 'context.window_exceeded',
          );
          throw error;
        }
      }
      if (!overflow && (await retryAfterFailure(d, progress, failure, attempt, signal))) {
        const retry = await gateCall(control, run, assembled.estimateTokens);
        if (!retry) {
          close('cancelled', progress.usageEventId);
          return { kind: 'gated' };
        }
        run = retry;
        ctx.db.write((tx) => {
          linkUsage(ctx, tx, { ...run, stepId, usageEventId: progress.usageEventId });
          if (progress.streamed) discard(tx);
        });
        d.ports.context.retryStep?.(stepId, assembled.estimateTokens);
        continue;
      }
      if (signal.aborted) {
        close('cancelled', progress.usageEventId);
        return { kind: 'cut' };
      }
      if (overflow && overflowed) {
        close('failed', progress.usageEventId, 'context.window_exceeded');
        return {
          kind: 'failed',
          error: new KodaError('context.window_exceeded'),
          resetAt: progress.resetAt,
        };
      }
      close('failed', progress.usageEventId, failure.code);
      return {
        kind: 'failed',
        error: failure,
        resetAt: progress.resetAt,
        ...(progress.streamed && !progress.finished ? { discardPartial: discardClosed } : {}),
      };
    }
    if (result.interrupted || signal.aborted) {
      close('cancelled', result.usageEventId);
      return { kind: 'cut' };
    }
    close('done', result.usageEventId);
    if (result.usage) {
      d.ports.context.reported({
        runId: run.runId,
        sessionId: run.sessionId,
        modelId: run.modelId,
        assembled,
        usage: result.usage,
      });
    }
    return result.calls.length > 0 ? { kind: 'calls', calls: result.calls } : { kind: 'final' };
  }
}
