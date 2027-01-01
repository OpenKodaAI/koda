import { isKnownErrorCode } from '@koda/contracts/errors';
import { RuntimeEventSchema, type RuntimeEvent } from '@koda/contracts/entities/runtime';
import type { ContextRun } from '../../context';
import { KodaError, isKodaError } from '../../kernel';
import type { ExternalTurn, RuntimeHandle } from '../../runtimes';
import type { RunFacts, StepOutcome } from '../runner/model-step';
import { openModelStep, finishModelStep } from '../runner/step-rows';
import type { RunnerPorts } from '../runner/ports';
import { interrupt, type Attempt, type CliHost, type Instance } from './host';
import { cliFailure, reporting } from './usage';
import { notifications } from './tools';
import { output } from './output';

type End = Extract<RuntimeEvent, { type: 'turn.completed' }>;
type StreamSpec = {
  host: CliHost;
  s: Instance;
  a: Attempt;
  handle: RuntimeHandle;
  turn: ExternalTurn;
  run: RunFacts;
  input: ContextRun;
  ports: RunnerPorts;
  systemTokens: number;
  fileChanged?: true;
  started(): void;
};

function ended(
  end: End | undefined,
  failure: ReturnType<typeof cliFailure> | undefined,
  cut: boolean,
): StepOutcome {
  if (cut) return { kind: 'cut' };
  if (failure) {
    if (failure.error.code !== 'provider.usage_limit' || end?.stopReason === 'error')
      return failure;
    if (!end || end.stopReason === 'end') throw new KodaError('runtime.protocol_error');
  }
  if (!end) throw new KodaError('runtime.process_exited');
  if (end.stopReason === 'end') return { kind: 'final' };
  if (end.stopReason === 'refusal') throw new KodaError('provider.content_filtered');
  if (end.stopReason === 'interrupted' || end.stopReason === 'max-steps')
    throw new KodaError('limit.reached', {
      params: { limit: end.stopReason === 'interrupted' ? 'wall_time' : 'max_steps' },
    });
  throw new KodaError('runtime.protocol_error');
}
function checkEvent({ a, turn }: StreamSpec, event: RuntimeEvent, end: End | undefined) {
  if (end || ('turnId' in event && event.turnId !== turn.turnId))
    throw new KodaError('runtime.protocol_error');
  if (
    !a.started &&
    !a.stop.signal.aborted &&
    !['turn.started', 'turn.completed', 'runtime.error'].includes(event.type)
  )
    throw new KodaError('runtime.protocol_error');
}

function presenter(
  spec: StreamSpec,
  usage: ReturnType<typeof reporting>,
  out: ReturnType<typeof output>,
) {
  const { host, run } = spec;
  let beforeTokens: number | undefined;
  return (event: RuntimeEvent) => {
    switch (event.type) {
      case 'text.delta':
        out.delta('text', event.text);
        break;
      case 'reasoning.delta':
        out.delta('reasoning', event.text);
        break;
      case 'plan.updated':
        out.plan(event.items);
        break;
      case 'context.reported':
        usage.context(event);
        break;
      case 'rate_limit.reported':
        usage.limit(event);
        break;
      case 'model.changed':
        usage.model(event.slug);
        break;
      case 'compaction.started':
        beforeTokens = event.beforeTokens;
        break;
      case 'compaction.completed':
        usage.compacted();
        host.ctx.compactions?.runtimeCompleted?.(run.sessionId, {
          beforeTokens: event.beforeTokens ?? beforeTokens,
          afterTokens: event.afterTokens,
        });
        beforeTokens = undefined;
        break;
      // A report can veto replay. Only a scan of the leased root can attest a file change.
      case 'file.changed':
        spec.fileChanged = true;
        break;
      case 'input.requested':
        break;
    }
  };
}
export function subscriptionBudget(ports: RunnerPorts, run: RunFacts) {
  const verdict = ports.budgets.check({
    ...run,
    externalRuntime: true,
    inputTokens: 0,
    maxOutputTokens: 0,
  });
  return verdict.kind === 'ok' ? null : ({ kind: 'budget', action: verdict.kind } as const);
}
async function consume(
  spec: StreamSpec,
  usage: ReturnType<typeof reporting>,
  tools: ReturnType<typeof notifications>,
): Promise<StepOutcome> {
  const { s, a, host, handle, run, ports } = spec;
  const out = output(spec);
  let failure: ReturnType<typeof cliFailure> | undefined;
  let end: End | undefined;
  const present = presenter(spec, usage, out);
  try {
    for await (const raw of s.runtime.events(handle)) {
      const event = RuntimeEventSchema.parse(raw);
      checkEvent(spec, event, end);
      if ('callId' in event) {
        tools.accept(event);
        continue;
      }
      if (event.type === 'runtime.error') {
        const error = new KodaError(
          isKnownErrorCode(event.error.code) ? event.error.code : 'runtime.protocol_error',
        );
        failure = cliFailure(error, host.ctx.clock.now(), event.error.message.params?.['resetAt']);
        continue;
      }
      if (event.type === 'turn.completed') {
        end = event;
        continue;
      }
      if (event.type === 'usage.reported') {
        usage.report(event);
        if (subscriptionBudget(ports, run)) interrupt(s, 'budget');
        continue;
      }
      if (a.stop.signal.aborted) continue;
      if (event.type === 'turn.started') {
        if (a.started) throw new KodaError('runtime.protocol_error');
        a.started = true;
        spec.started();
        usage.model(event.model);
        continue;
      }
      present(event);
    }
    await a.steer;
    if (!a.started && end?.stopReason === 'end') throw new KodaError('runtime.protocol_error');
    return ended(end, failure, a.stop.signal.aborted);
  } finally {
    out.flush();
  }
}
export async function stream(spec: StreamSpec): Promise<StepOutcome> {
  const { host, s, a, turn, handle, run, input, systemTokens } = spec;
  const { ctx, deps } = host;
  const stepId = turn.turnId;
  const step = { runId: run.runId, sessionId: run.sessionId, stepId };
  const tools = notifications(host, a, run.sessionId, run.agentId);
  const usage = reporting(host, s, stepId, run, input, systemTokens);
  const startMessageId = a.messageId;
  const first = ctx.db.write((tx) => {
    openModelStep(ctx, tx, { ...step, messageId: startMessageId, effort: s.start.model.effort });
    return host.writer.endStep(tx, startMessageId) ?? 0;
  });
  let result: StepOutcome = { kind: 'cut' };
  try {
    await s.runtime.send(handle, turn);
    result = await consume(spec, usage, tools);
  } catch (cause) {
    if (!a.stop.signal.aborted)
      result = cliFailure(
        isKodaError(cause) ? cause : new KodaError('runtime.protocol_error'),
        ctx.clock.now(),
      );
  } finally {
    try {
      if (tools.drain() && result.kind === 'final') result = { kind: 'gated' };
    } finally {
      delete a.turn;
      deps.runtimes.releaseMediated(turn);
      // Row 12a already cleared the old grant. A user can grant a retry while the interrupted stream drains.
      if (a.interrupt !== 'approval-expired') deps.approvals.endTurn(run.runId);
    }
    const status =
      result.kind === 'final' ? 'done' : result.kind === 'failed' ? 'failed' : 'cancelled';
    const errorCode = result.kind === 'failed' ? result.error.code : undefined;
    const usageEventId = usage.end(
      status === 'done' ? 'ok' : status === 'failed' ? 'error' : 'aborted',
      a.started,
      errorCode,
    );
    ctx.db.write((tx) =>
      finishModelStep(ctx, tx, {
        ...step,
        status,
        usageEventId,
        ...(errorCode ? { errorCode } : {}),
        blocksEnd: host.writer.endStep(tx, a.messageId),
      }),
    );
  }
  if (result.kind === 'failed') {
    result.cliAttempt = {
      stepId,
      credentialId: s.target.credentialId,
      fileChanged: !!spec.fileChanged,
    };
    result.discardPartial = (tx) => {
      const from = a.messageId === startMessageId ? first : 0;
      host.writer.discardAttempt(tx, a.messageId, from);
      tx.conn.prepare('update steps set blocks_end=? where id=?').run(from, stepId);
    };
  }
  return result;
}
