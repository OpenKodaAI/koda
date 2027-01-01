import * as z from 'zod';
import { idSchema } from '../schemas/ids';

/**
 * The usage ledger's write side (L21 §2.1, §5.1–§5.3, §5.8). `UsageEventInput` is what the internal
 * port `record(event)` takes (L21 §3): `purpose` is required, so a model call without one does not
 * compile (L21 §5.1 rule, AC 2). Every list here is the `CHECK` list of the migration
 * `20261218000200_usage_init`.
 */

/** L21 §5.1, closed. Not purposes: `precheck` (R22), `summary`, `tool-model`. */
export const USAGE_PURPOSES = [
  'chat',
  'sub-agent',
  'automation',
  'routing',
  'review',
  'explain-failure',
  'title',
  'handoff',
  'compaction',
  'token-count',
  'embedding',
  'memory-consolidation',
  'transcription',
  'speech',
  'ocr',
  'probe',
  'connection-test',
] as const;
export const UsagePurposeSchema = z.enum(USAGE_PURPOSES);
export type UsagePurpose = z.infer<typeof UsagePurposeSchema>;

/** L21 §2.1 `runtime`. */
export const USAGE_RUNTIMES = [
  'native',
  'claude-cli',
  'codex',
  'copilot',
  'acp',
  'embedder',
] as const;
export const UsageRuntimeSchema = z.enum(USAGE_RUNTIMES);
export type UsageRuntime = z.infer<typeof UsageRuntimeSchema>;

/** L21 §2.1 `source`: who pays (`api` = billed money; `subscription` = API-equivalent only). */
export const USAGE_SOURCES = ['api', 'subscription', 'local'] as const;
export const UsageSourceSchema = z.enum(USAGE_SOURCES);
export type UsageSource = z.infer<typeof UsageSourceSchema>;

/** L21 §5.3 step 4. */
export const COST_SOURCES = ['provider', 'computed', 'runtime', 'none'] as const;
export const CostSourceSchema = z.enum(COST_SOURCES);
export type CostSource = z.infer<typeof CostSourceSchema>;

/** L21 §5.8. */
export const ESTIMATE_REASONS = ['aborted', 'no-usage', 'partial'] as const;
export const EstimateReasonSchema = z.enum(ESTIMATE_REASONS);
export type EstimateReason = z.infer<typeof EstimateReasonSchema>;

/** L21 §4.1: a row is written once in one of these states. */
export const USAGE_STATUSES = ['ok', 'error', 'aborted'] as const;
export const UsageStatusSchema = z.enum(USAGE_STATUSES);
export type UsageStatus = z.infer<typeof UsageStatusSchema>;

/** L21 §2.1 `origin`; only `mirror` (M10) writes `host`. */
export const USAGE_ORIGINS = ['local', 'host'] as const;

/** L21 §2.1 `mirror_flag` (M10). */
export const USAGE_MIRROR_FLAGS = ['model_not_in_bundle', 'cost_mismatch'] as const;

export const UsageEventIdSchema = idSchema('use');

/** A reported count: validated as a finite number; the recorder clamps negatives and fractions to 0 (L21 §5.2). */
const Reported = z.number().finite().optional();
/** Attribution refs match the `usage.recorded` payload (L21 §3): at most 64 characters. */
const Ref = z.string().min(1).max(64);

/**
 * Token counts as reported, already split by the caller's runtime mapping (L21 §5.2 field table).
 * Missing fields are 0.
 */
export const UsageCountsSchema = z.strictObject({
  inputTokens: Reported,
  cacheReadTokens: Reported,
  cacheWrite5mTokens: Reported,
  cacheWrite1hTokens: Reported,
  outputTokens: Reported,
  reasoningTokens: Reported,
  audioInTokens: Reported,
  audioOutTokens: Reported,
  imageCount: Reported,
});
export type UsageCounts = z.infer<typeof UsageCountsSchema>;

/** The largest time value a JavaScript `Date` holds (ECMA-262 §21.4.1.1). */
const MAX_DATE_MS = 8_640_000_000_000_000;

/** L21 §3 `record(event: UsageEventInput)`. Cost columns are computed by the recorder (§5.3). */
export const UsageEventInputSchema = z.strictObject({
  /** ms, start and end of the call or turn; at most the last instant a `Date` can hold. */
  startedAt: z.number().int().min(0).max(MAX_DATE_MS),
  at: z.number().int().min(0).max(MAX_DATE_MS),
  /** `<run or job id>:<step>:<attempt>:<model_slug>:<report_seq>` (L21 §5.2). */
  idempotencyKey: z.string().min(1).max(512),
  purpose: UsagePurposeSchema,
  runtime: UsageRuntimeSchema,
  source: UsageSourceSchema,
  providerId: idSchema('prv').nullable(),
  credentialId: idSchema('crd').nullable(),
  providerBrand: z.string().min(1).max(32),
  providerLabel: z.string().max(80),
  modelId: z.string().min(1).max(256),
  modelSlug: z.string().min(1).max(200),
  modelLabel: z.string().max(200),
  attribution: z
    .strictObject({
      agentId: idSchema('agt').optional(),
      conversationId: Ref.optional(),
      sessionId: Ref.optional(),
      runId: Ref.optional(),
      stepId: Ref.optional(),
      parentRunId: Ref.optional(),
      rootRunId: Ref.optional(),
      taskId: Ref.optional(),
      automationId: Ref.optional(),
      automationRunId: Ref.optional(),
      projectId: Ref.optional(),
      hostId: Ref.optional(),
    })
    .optional(),
  /** 0 = the run's primary model (L04 §5.9). */
  fallbackHop: z.number().int().min(0).max(2).optional(),
  /** 1 on the native runtime; null when the runtime reports per turn (L21 §5.2). */
  calls: z.number().int().min(0).nullable(),
  /** `null` when the call returned no usage: the recorder estimates (L21 §5.8). */
  usage: UsageCountsSchema.nullable(),
  toolFees: z.record(z.string().min(1).max(64), z.number().min(0)).optional(),
  /** Provider-reported billed cost (OpenRouter `usage.cost`), micro-USD (§5.3 step 4a). */
  providerCostMicro: z.number().int().min(0).optional(),
  /** Runtime-reported estimate (claude CLI share), micro-USD (§5.3 step 4c). */
  runtimeCostMicro: z.number().int().min(0).optional(),
  /** Set by the caller when it knows the counts are estimates (§5.8). */
  estimateReason: EstimateReasonSchema.optional(),
  status: UsageStatusSchema,
  errorCode: z.string().max(128).optional(),
  latencyMs: z.number().int().min(0).optional(),
  ttftMs: z.number().int().min(0).optional(),
});
export type UsageEventInput = z.infer<typeof UsageEventInputSchema>;

const MicroOrNull = z.number().int().min(0).nullable();

/**
 * L21 §5.9.9 `TodayUsage` (`usage.today`, the status bar and the Today popover): the `Usage`
 * fields of the local day and the top three models by tokens. Money is micro-USD; `null` follows
 * the null rule of §5.3 (unknown is a valid value).
 */
export const TodayUsageSchema = z.object({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cachedTokens: z.number().int().min(0),
  tokens: z.number().int().min(0),
  requests: z.number().int().min(0),
  cliTurns: z.number().int().min(0),
  billedMicro: MicroOrNull,
  equivalentMicro: MicroOrNull,
  unpricedRequests: z.number().int().min(0),
  estimatedRequests: z.number().int().min(0),
  topModels: z
    .array(
      z.object({
        modelId: z.string().min(1).max(256),
        label: z.string().max(200),
        tokens: z.number().int().min(0),
        billedMicro: MicroOrNull,
        equivalentMicro: MicroOrNull,
        share: z.number().min(0).max(1),
      }),
    )
    .max(3),
});
export type TodayUsage = z.infer<typeof TodayUsageSchema>;
