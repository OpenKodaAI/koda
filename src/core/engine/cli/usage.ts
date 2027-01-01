import { createHash } from 'node:crypto';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import {
  UsageCountsSchema,
  type UsageCounts,
  type UsageStatus,
} from '@koda/contracts/entities/usage';
import { idSchema } from '@koda/contracts/schemas/ids';
import { limitTokensOf, type ContextRun } from '../../context';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { fallbackHopOf } from '../runner/fallback-hop';
import type { RunFacts, StepOutcome } from '../runner/model-step';
import { linkUsage } from '../runner/step-rows';
import type { CliHost, Instance } from './host';
import { identity } from './state';
type Report = Extract<RuntimeEvent, { type: 'usage.reported' }>;
type Limit = Extract<RuntimeEvent, { type: 'rate_limit.reported' }>;

/** No plan has a longer window than a month. A run is not held for one that a CLI names (R5756). */
const FARTHEST_RESET_MS = 32 * 86_400_000;

export function cliFailure(
  error: KodaError,
  now: number,
  reset: unknown = error.messageRef.params?.['resetAt'],
): Extract<StepOutcome, { kind: 'failed' }> {
  const resetAt =
    error.code === 'provider.usage_limit' &&
    typeof reset === 'number' &&
    Number.isSafeInteger(reset) &&
    reset > now &&
    reset <= now + FARTHEST_RESET_MS
      ? reset
      : null;
  return { kind: 'failed', error, resetAt };
}
function difference(tx: WriteTx, s: Instance, report: Report, at: number) {
  const current = UsageCountsSchema.parse(report.usage);
  if (report.reportKind !== 'cumulative') return { counts: current, reset: false, save: () => {} };
  if (!report.threadRef) throw new KodaError('runtime.protocol_error');
  // A CLI controls thread ids, including collisions. Namespace its counters by the pinned owner.
  const ref = createHash('sha256')
    .update(
      JSON.stringify([s.target.credentialId, s.input.sessionId, s.input.agentId, report.threadRef]),
    )
    .digest('hex');
  const key = [s.target.runtime, ref, report.modelSlug];
  const raw = tx.conn
    .prepare(
      'select totals_json from usage_cumulative where runtime=? and thread_ref=? and model_slug=?',
    )
    .pluck()
    .get(...key);
  const previous = UsageCountsSchema.parse(raw ? JSON.parse(String(raw)) : {});
  const counts: UsageCounts = {};
  let reset = false;
  for (const k of Object.keys(UsageCountsSchema.shape) as (keyof UsageCounts)[]) {
    const delta = (current[k] ?? 0) - (previous[k] ?? 0);
    if (delta < 0) reset = true;
    counts[k] = delta;
  }
  return {
    counts: reset ? current : counts,
    reset,
    save: () =>
      tx.conn
        .prepare(
          `insert into usage_cumulative(runtime,thread_ref,model_slug,totals_json,updated_at)
 values(?,?,?,?,?) on conflict(runtime,thread_ref,model_slug) do update set totals_json=excluded.totals_json,updated_at=excluded.updated_at`,
        )
        .run(...key, JSON.stringify(current), at),
  };
}
export function reporting(
  host: CliHost,
  s: Instance,
  stepId: string,
  run: RunFacts,
  input: ContextRun,
  systemTokens: number,
) {
  const { ctx, deps } = host;
  const { runId, conversationId, sessionId, parentRunId, rootRunId, purpose } = run;
  const { runtime, hostId } = s.target;
  const providerId = idSchema('prv').parse(s.input.connectionId);
  const credentialId = idSchema('crd').parse(s.target.credentialId);
  const source = { ...identity(s.start), credentialId };
  const bus = { events: ctx.events, domainBus: deps.domainBus };
  const startedAt = ctx.clock.now();
  const fallbackHop = fallbackHopOf(ctx.db, runId);
  const clean = (text: string) => deps.context.redactor.redact(text).text;
  let last: string | null = null;
  let slug = s.start.model.slug;
  let explicit = false;
  function model(value: string) {
    if (!value) return;
    slug = clean(value).slice(0, 200);
    ctx.db.write((tx) =>
      tx.conn
        .prepare(
          'update runtime_sessions set model_slug=?,updated_at=? where session_id=? and agent_id=?',
        )
        .run(slug, ctx.clock.now(), sessionId, run.agentId),
    );
  }
  function snapshot(modelId: string, usage: UsageCounts | null, limit?: number) {
    const profile = deps.context.profiles.profileOf(modelId);
    deps.runtimeReport({
      sessionId,
      modelId,
      systemTokens,
      limit:
        limit ??
        (profile ? limitTokensOf({ profile, agentMaxOutputTokens: run.maxOutputTokens }) : 0),
      usage: usage
        ? {
            inputTokens: usage.inputTokens ?? 0,
            cacheReadTokens: usage.cacheReadTokens ?? 0,
            cacheWriteTokens: (usage.cacheWrite5mTokens ?? 0) + (usage.cacheWrite1hTokens ?? 0),
          }
        : null,
    });
  }
  function record(report: Report | null, status: UsageStatus, errorCode?: string) {
    const modelSlug = clean(report?.modelSlug || slug).slice(0, 200);
    const modelId = providerId + ':' + modelSlug;
    const at = ctx.clock.now();
    const event = {
      startedAt,
      at,
      status,
      ...(errorCode ? { errorCode } : {}),
      purpose,
      runtime,
      source: 'subscription',
      providerId,
      credentialId,
      providerBrand: input.providerBrand,
      providerLabel: clean(s.target.providerLabel).slice(0, 80),
      modelId,
      modelSlug,
      modelLabel: modelSlug,
      idempotencyKey: [runId, stepId, 0, modelSlug, report?.reportSeq ?? 0].join(':'),
      attribution: {
        agentId: source.agentId,
        conversationId,
        sessionId,
        runId,
        rootRunId,
        stepId,
        ...(parentRunId ? { parentRunId } : {}),
        ...run.work,
        ...(hostId ? { hostId } : {}),
      },
      fallbackHop,
      calls: runtime === 'copilot' || runtime === 'acp' ? (report?.calls ?? null) : null,
      ...(report?.costMicro !== undefined ? { runtimeCostMicro: report.costMicro } : {}),
    } as const;
    const result = ctx.db.write((tx) => {
      const delta = report && difference(tx, s, { ...report, modelSlug }, at);
      const usage = delta?.counts ?? null;
      const entry = deps.ledger.record(
        {
          ...event,
          usage,
          ...(delta?.reset || report?.estimated ? { estimateReason: 'partial' } : {}),
        },
        tx,
      );
      if (!entry.recorded) return null;
      delta?.save();
      if (last) linkUsage(ctx, tx, { sessionId, runId, stepId, usageEventId: last });
      if (report)
        publishEvent(bus, tx, 'runtime.usage_reported', 'system', {
          ...source,
          report: {
            ...report,
            modelSlug,
            ...(report.threadRef ? { threadRef: clean(report.threadRef) } : {}),
          },
        });
      return { usage, id: entry.usageEventId };
    });
    if (!result) return;
    last = result.id;
    if (!explicit) snapshot(modelId, result.usage);
  }
  return {
    model,
    compacted() {
      explicit = true;
    },
    report: (event: Report) => record(event, 'ok'),
    context(event: Extract<RuntimeEvent, { type: 'context.reported' }>) {
      explicit = true;
      snapshot(providerId + ':' + slug, { inputTokens: event.usedTokens }, event.limitTokens);
    },
    limit(event: Limit) {
      const windows = event.windows.map((w) => ({
        ...w,
        key: clean(w.key),
        resetsAt: w.resetsAt && clean(w.resetsAt),
      }));
      deps.cliUsage(credentialId, windows);
      ctx.db.write((tx) =>
        publishEvent(bus, tx, 'runtime.rate_limit_reported', 'system', {
          ...source,
          report: { ...event, windows },
        }),
      );
    },
    end(status: UsageStatus, started: boolean, errorCode?: string) {
      if (!last && started) record(null, status, errorCode);
      return last;
    },
  };
}
