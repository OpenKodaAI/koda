import { isId } from '@koda/contracts/ids';
import type { UsageCounts } from '@koda/contracts/entities/usage';
import { KodaError } from '../../kernel';
import type { AssembledTurn } from '../../context';
import type { ToolCallRequest } from '../../tools';
import { fallbackHopOf } from './fallback-hop';
import type { RoutedModel } from './ports';
import type { RunFacts, StepDeps } from './model-step';

function slugOf(modelId: string): string {
  const i = modelId.indexOf(':');
  return i < 0 ? modelId : modelId.slice(i + 1);
}

export interface Progress {
  finished: boolean;
  streamed: boolean;
  /** The ledger row of the call, also when it failed or was cut (L21 AC 8). */
  usageEventId: string | null;
  resetAt: number | null;
}

/** How a finished call ended other than normally (L05 §5.2 stop reasons; adv-m3 engine #8). */
function abnormalEnd(stopReason: string | null, calls: number): KodaError | undefined {
  if (stopReason === 'error') {
    return new KodaError('provider.bad_response', {
      detail: 'the model stream ended with an error',
    });
  }
  if (stopReason === 'refusal') return new KodaError('provider.content_filtered');
  // `length` (output cap) with no complete tool call: the answer is cut, never a silent success.
  if (stopReason === 'max-steps' && calls === 0) {
    return new KodaError('limit.reached', { params: { limit: 'max_output_tokens' } });
  }
  return undefined;
}

export async function stream(
  d: StepDeps,
  run: RunFacts,
  input: {
    stepId: string;
    messageId: string;
    assembled: AssembledTurn;
    attempt: number;
    model: RoutedModel | undefined;
    settle(left?: number): void;
  },
  signal: AbortSignal,
  progress: Progress,
) {
  const calls: ToolCallRequest[] = [];
  let usageEventId: string | null = null;
  let usage: UsageCounts | null = null;
  let interrupted = false;
  let stopReason: string | null = null;
  const slug = slugOf(run.modelId);
  for await (const event of d.ports.runtime.step({
    runId: run.runId,
    stepId: input.stepId,
    signal,
    model: {
      modelId: run.modelId,
      slug,
      credentialId: input.model?.credentialId,
      effort: input.model ? input.model.effort : run.effort,
      maxOutputTokens: run.maxOutputTokens,
    },
    request: input.assembled.request,
    attribution: {
      ...(isId('agt', run.agentId) ? { agentId: run.agentId } : {}),
      conversationId: run.conversationId,
      sessionId: run.sessionId,
      runId: run.runId,
      stepId: input.stepId,
      rootRunId: run.rootRunId,
      ...(run.parentRunId === null ? {} : { parentRunId: run.parentRunId }),
      ...run.work,
    },
    idempotencyKey: `${run.runId}:${input.stepId}:${input.attempt}:${slug}:0`,
    fallbackHop: fallbackHopOf(d.ctx.db, run.runId),
    purpose: run.purpose,
    settle: input.settle,
  })) {
    switch (event.type) {
      case 'text.delta':
        progress.streamed = true;
        d.writer.delta(input.messageId, 'text', event.text);
        d.ports.context.streamed?.(input.stepId, event.text);
        break;
      case 'reasoning.delta':
        progress.streamed = true;
        d.writer.delta(input.messageId, 'reasoning', event.text);
        d.ports.context.streamed?.(input.stepId, event.text);
        break;
      case 'tool.requested':
        calls.push({
          runId: run.runId,
          stepId: d.ctx.ids.next('stp'),
          sessionId: run.sessionId,
          agentId: run.agentId,
          toolName: event.tool,
          providerCallId: event.callId,
          args: event.input,
        });
        break;
      case 'usage.recorded':
        usageEventId = event.usageEventId;
        progress.usageEventId = event.usageEventId;
        usage = event.usage;
        break;
      case 'call.failed':
        usageEventId = event.usageEventId;
        progress.usageEventId = event.usageEventId;
        progress.resetAt = event.resetAt;
        break;
      case 'turn.completed':
        progress.finished = true;
        interrupted = event.stopReason === 'interrupted';
        stopReason = event.stopReason;
        break;
      default:
        break;
    }
  }
  const abnormal = interrupted ? undefined : abnormalEnd(stopReason, calls.length);
  if (abnormal) throw abnormal;
  return { calls, usageEventId, usage, interrupted };
}
