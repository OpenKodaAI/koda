import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema } from './agent-parts';
import { AutomationRunIdSchema } from './automation-runs';
import { BudgetBasisSchema } from './guardrails';
import { ConnectionIdSchema, ProviderBrandSchema, UsageWindowViewSchema } from './provider';
import { RunIdSchema, SessionIdSchema, StepIdSchema } from './session';
import { PROCESS_CATEGORIES } from './status';
import { TaskIdSchema } from './tasks';

/**
 * Usage reports (L21 §3, §5.9). Billed money (API keys) and the API price of subscription work are
 * separate everywhere and never added. `null` is an unknown amount: rows exist and none has a price.
 */

const Count = z.int().min(0);
const Usd = z.number().min(0).nullable();
const Share = z.number().min(0).max(1);
/** `(current - previous) / previous`; null when there is nothing to compare with. */
const Trend = z.number().min(-1).nullable();
const ModelRef = z.string().min(1).max(256);
const ProjectRef = z.string().min(1).max(64);
/** A bucket starts at local midnight or at a local hour, so the offset matters. */
const BucketStart = z.iso.datetime({ offset: true });

export const REPORT_RANGES = ['24h', '7d', '30d', '90d'] as const;
export const ReportRangeSchema = z.enum(REPORT_RANGES);

export const ReportFilterSchema = z.strictObject({
  range: ReportRangeSchema,
  agentId: AgentIdSchema.optional(),
  modelId: ModelRef.optional(),
  projectId: ProjectRef.optional(),
});
export type ReportFilter = z.infer<typeof ReportFilterSchema>;

const USAGE = {
  /** The four kinds of token added up. */
  tokens: Count,
  /** Includes the tokens written to a cache. */
  inputTokens: Count,
  outputTokens: Count,
  /** Read from a cache. */
  cachedTokens: Count,
  requests: Count,
  /** Turns of a runtime that reports once for each turn and gives no number of requests. */
  cliTurns: Count,
  billedUsd: Usd,
  equivalentUsd: Usd,
  unpricedRequests: Count,
  estimatedRequests: Count,
};
export const UsageSchema = z.strictObject(USAGE);
export type Usage = z.infer<typeof UsageSchema>;

const ByProvider = z.record(z.string().min(1).max(64), Usd);

/** One bucket of a series: an hour for `24h`, else a day. Empty buckets are present with zeros. */
export const UsagePointSchema = z.strictObject({
  date: BucketStart,
  inputTokens: Count,
  outputTokens: Count,
  cachedTokens: Count,
  requests: Count,
  billedUsd: Usd,
  equivalentUsd: Usd,
  /** Keyed by the `id` of `byProvider`. */
  billedByProvider: ByProvider,
  equivalentByProvider: ByProvider,
});
export type UsagePoint = z.infer<typeof UsagePointSchema>;

const Shares = z.strictObject({ billed: Share, equivalent: Share, tokens: Share });

/** `device` is the embedder on this machine; it has no connection. */
export const ProviderUsageRowSchema = z.strictObject({
  ...USAGE,
  id: z.union([ConnectionIdSchema, z.literal('device')]),
  brand: ProviderBrandSchema.nullable(),
  label: z.string().max(80).nullable(),
  local: z.boolean(),
  share: Shares,
  plan: z
    .strictObject({
      name: z.string().max(700),
      monthlyUsd: Usd,
      /** The prices the user entered, prorated to the range. */
      costUsd: Usd,
      used: Share.nullable(),
      limitLabel: z.string().max(80).optional(),
    })
    .optional(),
});
export type ProviderUsageRow = z.infer<typeof ProviderUsageRowSchema>;

/**
 * One model, agent or project. `system` holds work that belongs to no agent, `none` work outside
 * every project. A null `label` is a deleted agent or project whose name is gone.
 */
export const UsageBreakdownRowSchema = z.strictObject({
  ...USAGE,
  id: ModelRef,
  label: z.string().max(200).nullable(),
  /** The model slug, the role of the agent or `owner/name`. */
  sublabel: z.string().max(256).optional(),
  share: Shares,
  trend: z.strictObject({ tokens: Trend, billed: Trend, equivalent: Trend }),
});
export type UsageBreakdownRow = z.infer<typeof UsageBreakdownRowSchema>;

export const SESSION_USAGE_STATUSES = ['completed', 'running', 'failed', 'stopped'] as const;

/** Sums of the whole session, also when it began before the range. */
export const SessionUsageRowSchema = z.strictObject({
  id: SessionIdSchema,
  title: z.string().max(500),
  agentId: AgentIdSchema.nullable(),
  modelId: ModelRef.nullable(),
  startedAt: z.iso.datetime(),
  /** Time its runs were active. */
  durationSeconds: Count,
  tokens: Count,
  billedUsd: Usd,
  equivalentUsd: Usd,
  status: z.enum(SESSION_USAGE_STATUSES),
});
export type SessionUsageRow = z.infer<typeof SessionUsageRowSchema>;

const Money = z.strictObject({ billedUsd: Usd, equivalentUsd: Usd });

export const UsageReportSchema = z.strictObject({
  range: ReportRangeSchema,
  totals: z.strictObject({
    ...USAGE,
    activeAgents: Count,
    cacheHitRate: Share,
    trend: z.strictObject({ tokens: Trend, billed: Trend, equivalent: Trend, requests: Trend }),
  }),
  series: z.array(UsagePointSchema).max(90),
  byProvider: z.array(ProviderUsageRowSchema).max(1_000),
  byModel: z.array(UsageBreakdownRowSchema).max(2_000),
  byAgent: z.array(UsageBreakdownRowSchema).max(2_000),
  byProject: z.array(UsageBreakdownRowSchema).max(2_000),
  /** Monday first, 24 hours each; the busiest cell is 1. */
  activityHeatmap: z.array(z.array(Share).length(24)).length(7),
  sessions: z.array(SessionUsageRowSchema).max(50),
  /** The calendar month, whatever the range. */
  budget: z.strictObject({
    monthlyLimitUsd: Usd,
    basis: BudgetBasisSchema,
    spent: Money,
    projected: Money,
  }),
});
export type UsageReport = z.infer<typeof UsageReportSchema>;

export const SESSION_STEP_KINDS = ['context', 'plan', 'tool', 'edit', 'test', 'reply'] as const;

export const SessionStepSchema = z.strictObject({
  ...USAGE,
  /** The step, or the usage row of a compaction. */
  id: z.union([StepIdSchema, idSchema('use')]),
  kind: z.enum(SESSION_STEP_KINDS),
  startedAt: z.iso.datetime(),
  durationSeconds: z.number().min(0),
  /** The run ended here with an error. */
  failed: z.boolean(),
});
export type SessionStep = z.infer<typeof SessionStepSchema>;

export const ALERT_THRESHOLDS = [0.5, 0.7, 0.8, 0.9] as const;
export const AlertThresholdSchema = z.literal(ALERT_THRESHOLDS);
export const UsageAlertRuleSchema = z.strictObject({
  enabled: z.boolean(),
  threshold: AlertThresholdSchema,
});
export type UsageAlertRule = z.infer<typeof UsageAlertRuleSchema>;

/** The limits of one connection with their last seven periods, oldest first. */
export const ProviderLimitsSchema = z.strictObject({
  providerId: ConnectionIdSchema,
  windows: z.array(UsageWindowViewSchema).max(16),
  /** Keyed by the `id` of the window: how much of each past period was used. */
  history: z.record(z.string().min(1).max(64), z.array(Share).max(7)),
  rule: UsageAlertRuleSchema,
});
export type ProviderLimits = z.infer<typeof ProviderLimitsSchema>;

export const AgentUsageStatsSchema = z.strictObject({
  tokensThisWeek: Count,
  billedThisWeekUsd: Usd,
  equivalentThisWeekUsd: Usd,
  /** Some calls have no price, so the amounts are a part of the cost. */
  costPartial: z.boolean(),
  /** Oldest first; the last one is today. */
  tokensByDay: z.array(Count).length(7),
});
export type AgentUsageStats = z.infer<typeof AgentUsageStatsSchema>;

export const CostSubjectSchema = z.union([
  z.strictObject({ rootRunId: RunIdSchema }),
  z.strictObject({ automationRunId: AutomationRunIdSchema }),
  z.strictObject({ taskId: TaskIdSchema }),
  z.strictObject({ sessionId: SessionIdSchema }),
]);
export type CostSubject = z.infer<typeof CostSubjectSchema>;

/** A person starts `status.processes`; it lists what Koda runs, biggest first. */
export const ProcessRowSchema = z.strictObject({
  pid: Count,
  /** Why Koda started it, else the name of its executable. Never its arguments. */
  name: z.string().max(200),
  category: z.enum(PROCESS_CATEGORIES),
  bytes: Count,
});
export type ProcessRow = z.infer<typeof ProcessRowSchema>;
