import { generateText, type LanguageModel } from 'ai';
import * as z from 'zod';
import type { UsageCounts, UsageEventInput, UsageStatus } from '@koda/contracts/entities/usage';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import type { SecretRedactor } from '../secrets';
import type {
  EffortMapper,
  ModelTarget,
  ModelTargets,
  OneShotInput,
  OneShotResult,
  ProviderOptionsFragment,
  UsageRecorder,
} from './ports';
import { failureUsage, recordPreservingOutcome } from './failure-usage';
import { receivedSuccessfulResponse, refuseModelDownloads, sdkFailure } from './sdk-errors';
import { providerCostMicro, usageCounts } from './usage-map';

/**
 * The one-shot gateway (M2 breakdown §3 D item 6; L21 §5.1, §5.2): one model call, effort applied
 * through `Effort.native`, exactly one ledger row through `UsageRecorder.record` whatever the
 * outcome. Retries belong to the caller (`maxRetries: 0`): each attempt is its own row with its own
 * idempotency key.
 */

export interface OneShotDeps {
  languageModel(target: ModelTarget): LanguageModel;
  /** Package B, composed after provider-net: compose passes a late-bound port. */
  targets: ModelTargets;
  pin?: ((agentId: string, modelId: string) => string | null) | undefined;
  effort: EffortMapper;
  usage: UsageRecorder;
  logger?: Pick<Logger, 'error'> | undefined;
  clock: Clock;
  ids: IdGenerator;
  redactor: Pick<SecretRedactor, 'redact'>;
}

/** `providerOptions` is JSON objects by provider; package A's fragment is checked before use. */
const FragmentSchema = z.record(z.string().min(1), z.record(z.string(), z.json()));

type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;

export function providerOptionsFor(
  deps: Pick<OneShotDeps, 'effort'>,
  target: ModelTarget,
  input: Pick<OneShotInput, 'effort'>,
): ProviderOptions | undefined {
  if (input.effort === undefined || target.profile.efforts.length === 0) return undefined;
  const { effective } = deps.effort.resolve(input.effort, target.profile.efforts);
  if (effective === null) return undefined;
  const fragment: ProviderOptionsFragment | null = deps.effort.native(target.profile, effective);
  if (fragment === null) return undefined;
  const parsed = FragmentSchema.safeParse(fragment);
  if (!parsed.success)
    throw new KodaError('core.internal', { detail: 'effort fragment is not JSON' });
  return parsed.data as ProviderOptions;
}

type MeteredInput = Pick<
  OneShotInput,
  'purpose' | 'idempotencyKey' | 'signal' | 'attribution' | 'settle'
>;
interface Response<T> {
  value: T;
  usage: UsageCounts | null;
  cost?: number | undefined;
}

function idempotencyKey(input: MeteredInput, target: ModelTarget, ids: IdGenerator): string {
  // `<run or job id>:<step>:<attempt>:<model_slug>:<report_seq>` (L21 §5.2); a one-shot is its
  // own job of one step and one report.
  return input.idempotencyKey ?? `${input.purpose}:${ids.ulid()}:0:1:${target.slug}:0`;
}

function baseEvent(
  input: MeteredInput,
  target: ModelTarget,
  key: string,
  startedAt: number,
): Omit<UsageEventInput, 'at' | 'usage' | 'status'> {
  const { connection, credential } = target;
  return {
    startedAt,
    idempotencyKey: key,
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
    calls: 1,
  };
}

export async function metered<T>(
  deps: OneShotDeps,
  target: ModelTarget,
  input: MeteredInput,
  request: (seen: { responded: boolean }) => Promise<Response<T>>,
) {
  const key = idempotencyKey(input, target, deps.ids);
  const startedAt = deps.clock.now();
  const base = baseEvent(input, target, key, startedAt);
  const finish = (row: Pick<UsageEventInput, 'usage' | 'status'> & Partial<UsageEventInput>) => {
    const at = deps.clock.now();
    input.settle?.();
    deps.usage.record({ ...base, ...row, at, latencyMs: Math.max(0, at - startedAt) });
    return Math.max(1, at - startedAt);
  };

  const seen = { responded: false };

  let result: Response<T>;
  try {
    result = await request(seen);
  } catch (error) {
    const { error: mapped } = sdkFailure(error, deps.redactor, deps.clock.now(), input.signal);
    const status: Extract<UsageStatus, 'error' | 'aborted'> =
      mapped.code === 'rpc.cancelled' ? 'aborted' : 'error';
    const usage = failureUsage(status, {
      usage: null,
      responded:
        seen.responded || !!target.delivery?.possibleCharge || receivedSuccessfulResponse(error),
    });
    recordPreservingOutcome(() => finish({ status, usage, errorCode: mapped.code }), deps.logger);
    throw mapped;
  }

  const { usage, value, cost } = result;
  const latencyMs = finish({
    status: 'ok',
    usage,
    ...(usage === null ? { estimateReason: 'no-usage' as const } : {}),
    ...(cost !== undefined ? { providerCostMicro: cost } : {}),
  });
  return { value, usage, latencyMs };
}

function promptOf(input: OneShotInput) {
  if (!input.file) return { prompt: input.prompt };
  return {
    messages: [
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: input.prompt },
          { type: 'file' as const, data: input.file.bytes, mediaType: input.file.mime },
        ],
      },
    ],
  };
}

/** Runs one call against an already resolved target (also used by the connection test). */
export async function runOneShot(
  deps: OneShotDeps,
  target: ModelTarget,
  input: OneShotInput,
): Promise<OneShotResult> {
  const providerOptions = providerOptionsFor(deps, target, input);
  const model = deps.languageModel(target);

  const {
    value: text,
    usage,
    latencyMs,
  } = await metered(deps, target, input, async (seen) => {
    const result = await generateText({
      model,
      ...promptOf(input),
      ...(input.system !== undefined ? { instructions: input.system } : {}),
      maxOutputTokens: input.maxOutputTokens,
      maxRetries: 0,
      ...refuseModelDownloads(seen),
      ...(providerOptions ? { providerOptions } : {}),
      ...(input.signal ? { abortSignal: input.signal } : {}),
    });
    return {
      value: result.text,
      usage: usageCounts(result.usage, result.providerMetadata),
      cost: providerCostMicro(result.providerMetadata),
    };
  });
  return { text, usage, latencyMs };
}

export async function oneShotTarget(
  deps: OneShotDeps,
  input: Pick<OneShotInput, 'modelId' | 'attribution' | 'delivery'>,
) {
  const agentId = input.attribution?.agentId;
  const pin = agentId ? deps.pin?.(agentId, input.modelId) : undefined;
  const target = await deps.targets.target(input.modelId, pin ?? undefined);
  // A directory may share its resolved target between calls.
  return input.delivery ? { ...target, delivery: input.delivery } : target;
}

export function createOneShot(deps: OneShotDeps) {
  return async function oneShot(input: OneShotInput): Promise<OneShotResult> {
    const target = await oneShotTarget(deps, input);
    return runOneShot(deps, target, input);
  };
}
