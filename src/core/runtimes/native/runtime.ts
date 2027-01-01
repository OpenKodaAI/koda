import {
  ENFORCEMENT_MATRIX,
  RuntimeEventSchema,
  type RuntimeCapabilities,
  type RuntimeEvent,
} from '@koda/contracts/entities/runtime';
import { KodaError, isKodaError } from '../../kernel';
import type {
  ModelOneShot,
  ModelStepPart,
  ModelSteps,
  NativeRuntime,
  NativeStepEvent,
  RuntimeTurn,
} from '../ports';

/**
 * The native runtime (L05 §5.2): one step = one model call through provider-net's step stream,
 * tools declared without `execute` (AC 3). It maps the stream to the normalised events of §3.2,
 * each parsed with the contract's schema before it leaves (model output is external data), and
 * reports usage per call (`reportKind = 'per-call'`, `calls = 1`). Interrupts cut the step's own
 * signal; the run driver owns everything after the step (L09, L08, the next step).
 */

const PERMISSION_MODES = ['plan', 'ask', 'auto-edit', 'full-access'] as const;

const CAPABILITIES: RuntimeCapabilities = {
  steer: 'native',
  resume: true,
  compact: false,
  oneShot: true,
  models: [],
  permissionModes: [...PERMISSION_MODES],
  fullAccess: { ackRequired: false, unenforced: [] },
  enforcement: [...(ENFORCEMENT_MATRIX.native ?? [])],
};

const STOP: Record<
  Extract<ModelStepPart, { type: 'finish' }>['finishReason'],
  Extract<RuntimeEvent, { type: 'turn.completed' }>['stopReason']
> = {
  stop: 'end',
  'tool-calls': 'end',
  length: 'max-steps',
  'content-filter': 'refusal',
  error: 'error',
  other: 'end',
};

function event(raw: RuntimeEvent): RuntimeEvent {
  const parsed = RuntimeEventSchema.safeParse(raw);
  if (!parsed.success) {
    throw new KodaError('provider.bad_response', { detail: `invalid ${raw.type} from the model` });
  }
  return parsed.data;
}

export function createNativeRuntime(deps: {
  steps: ModelSteps;
  oneShot: ModelOneShot;
  /** The Core clock: a reset hint (`retry-after`) becomes an instant. */
  now?: () => number;
}): NativeRuntime {
  const active = new Map<string, AbortController>();

  async function* step(input: RuntimeTurn): AsyncGenerator<NativeStepEvent> {
    const own = new AbortController();
    active.get(input.runId)?.abort('superseded');
    active.set(input.runId, own);
    const signal = AbortSignal.any([input.signal, own.signal]);
    const turnId = input.stepId;
    let reportSeq = 0;
    try {
      yield event({
        type: 'turn.started',
        turnId,
        model: input.model.slug,
        effort: input.model.effort,
      });
      const parts = deps.steps.stream({
        modelId: input.model.modelId,
        credentialId: input.model.credentialId,
        purpose: input.purpose,
        idempotencyKey: input.idempotencyKey,
        ...(input.fallbackHop === undefined ? {} : { fallbackHop: input.fallbackHop }),
        messages: input.request.messages,
        tools: input.request.tools,
        providerOptions: input.request.providerOptions,
        ...(input.model.maxOutputTokens === null
          ? {}
          : { maxOutputTokens: input.model.maxOutputTokens }),
        ...(input.model.effort === null ? {} : { effort: input.model.effort }),
        attribution: input.attribution,
        signal,
        settle: input.settle,
      });
      for await (const part of parts) {
        switch (part.type) {
          case 'text-delta':
            if (part.text.length > 0)
              yield event({ type: 'text.delta', blockId: `${turnId}:text`, text: part.text });
            break;
          case 'reasoning-delta':
            if (part.text.length > 0)
              yield event({ type: 'reasoning.delta', blockId: `${turnId}:think`, text: part.text });
            break;
          case 'tool-call':
            // Classes are L08's (the pipeline classifies before L09 decides): none claimed here.
            yield event({
              type: 'tool.requested',
              callId: part.toolCallId,
              tool: part.toolName,
              input: part.input,
              riskClasses: [],
            });
            break;
          case 'finish': {
            const usage: Record<string, number> = {};
            for (const [key, value] of Object.entries(part.usage ?? {}))
              if (typeof value === 'number') usage[key] = value;
            yield event({
              type: 'usage.reported',
              modelSlug: input.model.slug,
              usage,
              ...(part.costMicro === undefined ? {} : { costMicro: part.costMicro }),
              estimated: part.usage === null,
              reportKind: 'per-call',
              calls: 1,
              reportSeq: reportSeq++,
            });
            yield { type: 'usage.recorded', usageEventId: part.usageEventId, usage: part.usage };
            yield event({ type: 'turn.completed', turnId, stopReason: STOP[part.finishReason] });
            break;
          }
          case 'failed':
            yield {
              type: 'call.failed',
              usageEventId: part.usageEventId,
              resetAt:
                part.retryAfterMs === null || !deps.now ? null : deps.now() + part.retryAfterMs,
            };
            break;
        }
      }
    } catch (error) {
      if (signal.aborted) {
        yield event({ type: 'turn.completed', turnId, stopReason: 'interrupted' });
        return;
      }
      throw isKodaError(error)
        ? error
        : new KodaError('core.internal', { detail: 'native step failed' });
    } finally {
      if (active.get(input.runId) === own) active.delete(input.runId);
    }
  }

  return {
    kind: 'native',
    capabilities: () => CAPABILITIES,
    step,
    async *turn(input) {
      for await (const e of step(input)) {
        if (e.type !== 'usage.recorded' && e.type !== 'call.failed') yield e;
      }
    },
    interrupt(runId, reason) {
      active.get(runId)?.abort(reason);
    },
    steer: () => 'injected',
    compact: () => 'unsupported',
    oneShot: (input) => deps.oneShot.oneShot(input),
    dispose() {
      for (const controller of active.values()) controller.abort('shutdown');
      active.clear();
    },
  };
}
