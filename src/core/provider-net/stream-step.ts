import {
  jsonSchema,
  streamText,
  tool,
  type ModelMessage,
  type ProviderMetadata,
  type ToolSet,
} from 'ai';
import * as z from 'zod';
import { searchExchange, type NativeSearch } from './native-search';
import type { EffortLevel } from '@koda/contracts/entities/model';
import type {
  UsageCounts,
  UsageEventInput,
  UsagePurpose,
  UsageStatus,
} from '@koda/contracts/entities/usage';
import { KodaError, type Clock, type Logger } from '../kernel';
import type { SecretRedactor } from '../secrets';
import { failureUsage, recordPreservingOutcome } from './failure-usage';
import { providerOptionsFor } from './one-shot';
import type { EffortMapper, ModelTarget, ModelTargets, UsageRecorder } from './ports';
import { refuseModelDownloads, sdkFailure } from './sdk-errors';
import { providerCostMicro, usageCounts } from './usage-map';

/**
 * One native-runtime step (L05 §5.2; M3 breakdown §3 N): one `streamText` call whose tools are
 * declared **without `execute`** (L05 AC 3), so the SDK only reports the calls and Koda runs them
 * through L09 and L08. The AI SDK's URL download is refused for every URL (R115, Q16). Exactly
 * one ledger row is written per call whatever the outcome (L21 §5.1); what a failed or aborted
 * call writes is `failureUsage` (L21 §5.8, AC 8). Retries belong to the caller (`maxRetries: 0`).
 */

export interface StepTool {
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  /** Client tool options. The assembler places BP1 on a stable prefix message (L07 §5.9). */
  providerOptions?: StepProviderOptions | undefined;
}

/** JSON objects by provider name, as `providerOptions` takes them. */
export type StepProviderOptions = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface StepStreamInput {
  /** `<prv_id>:<slug>`, resolved through `ModelTargets`. */
  modelId: string;
  credentialId?: string | undefined;
  purpose: UsagePurpose;
  /** L21 §5.2 key: `<run id>:<step id>:<attempt>:<slug>:0`. */
  idempotencyKey: string;
  /** Which model of the chain of the run this is (L21 §2.1). */
  fallbackHop?: number | undefined;
  /** The assembled request (L07 §5.1): the AI SDK `ModelMessage` shape, passed unchanged. */
  messages: readonly ModelMessage[];
  tools: readonly StepTool[];
  providerOptions?: StepProviderOptions | undefined;
  maxOutputTokens?: number | undefined;
  effort?: EffortLevel | undefined;
  attribution?: UsageEventInput['attribution'];
  signal: AbortSignal;
  /** As in `OneShotInput`. */
  settle?: ((left?: number) => void) | undefined;
}

export type StepFinishReason =
  'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'other';

export type StepStreamPart =
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | {
      type: 'finish';
      finishReason: StepFinishReason;
      /** As written to the ledger; `null` when the vendor reported none. */
      usage: UsageCounts | null;
      costMicro: number | undefined;
      /** The ledger row (`use_…`). */
      usageEventId: string | null;
    }
  /**
   * The call failed or was aborted (yielded just before the error is thrown): its ledger row, so
   * the step links it (L06 §2.3 `steps.usage_event_id`, L21 AC 8), and the provider's reset hint
   * (`retry-after`) when it gave one (L06 row 27 `hold_until`).
   */
  | { type: 'failed'; usageEventId: string | null; retryAfterMs: number | null };

export interface StepStreamDeps {
  search?: () => NativeSearch;
  languageModel(target: ModelTarget): Parameters<typeof streamText>[0]['model'];
  targets: ModelTargets;
  effort: EffortMapper;
  usage: UsageRecorder;
  clock: Clock;
  redactor: Pick<SecretRedactor, 'redact'>;
  logger?: Pick<Logger, 'error'> | undefined;
}

/** `fullStream` parts that are not the vendor's: `start` is emitted before any request is made. */
const NOT_A_RESPONSE = new Set(['start', 'error', 'abort']);
/** The first of these is the first token (`ttftMs`). */
const FIRST_TOKEN = new Set(['text-delta', 'reasoning-delta', 'tool-input-start', 'tool-call']);

type SdkProviderOptions = NonNullable<Parameters<typeof streamText>[0]['providerOptions']>;
/** Call- and tool-level options are JSON objects by provider (checked before they reach the SDK). */
const OptionsSchema = z.record(z.string().min(1), z.record(z.string(), z.json()));

const RecordedSchema = z.object({ usageEventId: z.string().min(1) }).loose();
const FINISH = new Set<StepFinishReason>([
  'stop',
  'length',
  'content-filter',
  'tool-calls',
  'error',
  'other',
]);

function toolSet(tools: readonly StepTool[], search: ReturnType<typeof searchExchange>): ToolSet {
  const out: ToolSet = {};
  for (const t of tools) {
    if (t.name === 'web_search' && !search.connected) {
      if (search.offered) out[t.name] = search.offered;
      continue;
    }
    // No `execute`: the SDK reports the call and stops the step (L05 AC 3).
    out[t.name] = tool({
      description: t.description,
      inputSchema: jsonSchema({ ...(t.name === 'web_search' ? search.connected : t.inputSchema) }),
      ...(t.providerOptions
        ? { providerOptions: OptionsSchema.parse(t.providerOptions) as SdkProviderOptions }
        : {}),
    });
  }
  return out;
}

function baseEvent(
  input: StepStreamInput,
  target: ModelTarget,
  startedAt: number,
): Omit<UsageEventInput, 'at' | 'usage' | 'status'> {
  const { connection, credential } = target;
  return {
    startedAt,
    idempotencyKey: input.idempotencyKey,
    purpose: input.purpose,
    runtime: 'native',
    source: target.source,
    providerId: connection.id as UsageEventInput['providerId'],
    credentialId: (credential?.id ?? null) as UsageEventInput['credentialId'],
    providerBrand: connection.brand,
    providerLabel: (connection.name ?? connection.brand).slice(0, 80),
    modelId: target.modelId,
    modelSlug: target.slug,
    modelLabel: target.profile.name.slice(0, 200),
    ...(input.attribution ? { attribution: input.attribution } : {}),
    ...(input.fallbackHop === undefined ? {} : { fallbackHop: input.fallbackHop }),
    calls: 1,
  };
}

export function createStepStream(deps: StepStreamDeps) {
  return async function* streamStep(input: StepStreamInput): AsyncGenerator<StepStreamPart> {
    const target = await deps.targets.target(
      input.modelId,
      input.credentialId,
      input.attribution?.runId,
    );
    const search = searchExchange(deps, input, target);
    const startedAt = deps.clock.now();
    const base = baseEvent(input, target, startedAt);
    let firstAt: number | undefined;
    const record = (row: Pick<UsageEventInput, 'usage' | 'status'> & Partial<UsageEventInput>) => {
      const at = deps.clock.now();
      const toolFees = search.fees();
      // In one turn with the row: the call never counts twice, and there is no moment without it.
      input.settle?.();
      const result = deps.usage.record({
        ...(toolFees ? { toolFees } : {}),
        ...base,
        ...row,
        at,
        latencyMs: Math.max(0, at - startedAt),
        ...(firstAt === undefined ? {} : { ttftMs: Math.max(0, firstAt - startedAt) }),
      });
      const parsed = RecordedSchema.safeParse(result);
      return parsed.success ? parsed.data.usageEventId : null;
    };
    const providerOptions = {
      ...(input.providerOptions ?? {}),
      ...(providerOptionsFor(deps, target, { effort: input.effort }) ?? {}),
    };
    let recorded = false;
    /** What the vendor said so far: its usage (`finish-step`), and whether it answered at all. */
    const seen: { usage: UsageCounts | null; responded: boolean } = {
      usage: null,
      responded: false,
    };
    const recordSuccess = (row: Parameters<typeof record>[0]): string | null => {
      recorded = true;
      return recordPreservingOutcome(
        () => record(row),
        deps.logger,
        () => record({ ...row, usage: null, estimateReason: 'no-usage' }),
      );
    };
    const recordFailure = (status: 'error' | 'aborted', errorCode: string) => {
      recorded = true;
      const row = { status, usage: failureUsage(status, seen), errorCode };
      return recordPreservingOutcome(() => record(row), deps.logger);
    };
    try {
      const tools = toolSet(input.tools, search);
      const result = streamText({
        model: deps.languageModel(target),
        messages: search.messages,
        includeRawChunks: !!search.offered,
        allowSystemInMessages: true,
        ...(Object.keys(tools).length > 0 ? { tools } : {}),
        ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
        ...(Object.keys(providerOptions).length > 0
          ? { providerOptions: OptionsSchema.parse(providerOptions) as SdkProviderOptions }
          : {}),
        // The SDK prints the raw vendor error, including request fields, by default. The
        // fullStream error part below reaches sdkFailure and the Core redactor instead.
        onError: () => undefined,
        maxRetries: 0,
        abortSignal: input.signal,
        ...refuseModelDownloads(seen),
      });
      let metadata: ProviderMetadata | undefined;
      let reason: StepFinishReason = 'other';
      for await (const part of result.fullStream) {
        if (!NOT_A_RESPONSE.has(part.type)) seen.responded = true;
        if (FIRST_TOKEN.has(part.type)) firstAt ??= deps.clock.now();
        if (part.type === 'raw') {
          const link = search.raw(part.rawValue);
          if (link) yield { type: 'text-delta', text: link };
        } else if (
          part.type === 'tool-result' &&
          (part.providerExecuted || part.toolName === 'web_search')
        ) {
          await search.complete(part);
        } else if (
          part.type === 'tool-error' &&
          (part.providerExecuted || part.toolName === 'web_search')
        ) {
          throw new KodaError('provider.bad_response');
        } else if (part.type === 'text-delta') {
          search.assertSettled();
          yield { type: 'text-delta', text: part.text };
        } else if (part.type === 'reasoning-delta')
          yield { type: 'reasoning-delta', text: part.text };
        else if (part.type === 'tool-call' && !search.called(part))
          yield {
            type: 'tool-call',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.input,
          };
        else if (part.type === 'finish-step') {
          seen.usage = usageCounts(part.usage, part.providerMetadata);
          metadata = part.providerMetadata;
          reason = FINISH.has(part.finishReason as StepFinishReason)
            ? (part.finishReason as StepFinishReason)
            : 'other';
        } else if (part.type === 'error') throw part.error;
        else if (part.type === 'abort') throw new KodaError('rpc.cancelled');
      }
      search.assertSettled();
      const usage = seen.usage;
      const cost = providerCostMicro(metadata);
      // A stream that ended with an `error` finish is a failed call in the ledger (adv-m3 #8).
      const usageEventId = recordSuccess({
        status: reason === 'error' ? 'error' : 'ok',
        usage,
        ...(reason === 'error' ? { errorCode: 'provider.bad_response' } : {}),
        ...(usage === null ? { estimateReason: 'no-usage' as const } : {}),
        ...(cost === undefined ? {} : { providerCostMicro: cost }),
      });
      yield { type: 'finish', finishReason: reason, usage, costMicro: cost, usageEventId };
    } catch (error) {
      if (recorded) throw error;
      const failure = sdkFailure(error, deps.redactor, deps.clock.now(), input.signal);
      const mapped = failure.error;
      const status: Extract<UsageStatus, 'error' | 'aborted'> =
        mapped.code === 'rpc.cancelled' || firstAt !== undefined ? 'aborted' : 'error';
      const usageEventId = recordFailure(status, mapped.code);
      yield { type: 'failed', usageEventId, retryAfterMs: failure.retryAfterMs ?? null };
      throw mapped;
    } finally {
      // The consumer stopped reading (a steer cut the stream): the call was aborted.
      if (!recorded) recordFailure('aborted', 'rpc.cancelled');
    }
  };
}

export type StepStream = ReturnType<typeof createStepStream>;
