import type Database from 'better-sqlite3';
import type { Id } from '@koda/contracts/ids';
import type { USAGE_MIRROR_FLAGS, UsageEventInput } from '@koda/contracts/entities/usage';
import type { RowCost, TokenCounts, ToolFees } from './cost';
import type { LocalBucket } from './buckets';

/**
 * SQL of the write path: one `INSERT … ON CONFLICT (idempotency_key) DO NOTHING` into
 * `usage_events` and one upsert into `usage_hourly` (L21 §2.1, §2.3). Fact columns are written
 * once; there is no `UPDATE` of `usage_events` anywhere (AC 20).
 */

export type UsageMirrorFlag = (typeof USAGE_MIRROR_FLAGS)[number];

export interface LedgerRow {
  id: Id<'use'>;
  event: UsageEventInput;
  counts: TokenCounts;
  toolFees: ToolFees;
  cost: RowCost;
  estimated: boolean;
  estimateReason: string | null;
  local: LocalBucket;
  /** A row of a host (L21 §5.12). */
  mirrored?: { flag: UsageMirrorFlag | null };
}

const INSERT_EVENT = (conflict: '' | '(idempotency_key)') => `
insert into usage_events (
  id, origin, mirror_flag, at, started_at, idempotency_key, purpose, runtime, source,
  provider_id, credential_id, provider_brand, provider_label, model_id, model_slug, model_label,
  agent_id, conversation_id, session_id, run_id, step_id, parent_run_id, root_run_id, task_id,
  automation_id, automation_run_id, project_id, host_id, fallback_hop, calls,
  input_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, output_tokens,
  reasoning_tokens, audio_in_tokens, audio_out_tokens, image_count, tool_fees_json,
  cost_micro, cost_source, price_rule_id, price_rule_version, price_tier,
  estimated, estimate_reason, status, error_code, latency_ms, ttft_ms, local_bucket, local_weekday
) values (
  @id, @origin, @mirrorFlag, @at, @startedAt, @idempotencyKey, @purpose, @runtime, @source,
  @providerId, @credentialId, @providerBrand, @providerLabel, @modelId, @modelSlug, @modelLabel,
  @agentId, @conversationId, @sessionId, @runId, @stepId, @parentRunId, @rootRunId, @taskId,
  @automationId, @automationRunId, @projectId, @hostId, @fallbackHop, @calls,
  @input, @cacheRead, @cacheWrite5m, @cacheWrite1h, @output,
  @reasoning, @audioIn, @audioOut, @images, @toolFeesJson,
  @costMicro, @costSource, @priceRuleId, @priceRuleVersion, @priceTier,
  @estimated, @estimateReason, @status, @errorCode, @latencyMs, @ttftMs, @bucket, @weekday
) on conflict ${conflict} do nothing`;

/** Additive columns are summed; the snapshot labels are the latest row's (L21 §2.3). */
const UPSERT_HOURLY = `
insert into usage_hourly (
  local_bucket, provider_id, credential_id, model_id, agent_id, project_id, source, purpose,
  local_weekday, "rows", requests, cli_turns, input_tokens, cache_read_tokens, cache_write_tokens,
  output_tokens, tokens_total, billed_micro, equivalent_micro, unpriced, estimated,
  provider_brand, provider_label, model_label
) values (
  @bucket, @providerId, @credentialId, @modelId, @agentId, @projectId, @source, @purpose,
  @weekday, 1, @requests, @cliTurns, @input, @cacheRead, @cacheWrite,
  @output, @tokensTotal, @billed, @equivalent, @unpriced, @estimated,
  @providerBrand, @providerLabel, @modelLabel
) on conflict (local_bucket, provider_id, credential_id, model_id, agent_id, project_id, source, purpose)
do update set
  "rows" = "rows" + 1,
  requests = requests + excluded.requests,
  cli_turns = cli_turns + excluded.cli_turns,
  input_tokens = input_tokens + excluded.input_tokens,
  cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
  cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
  output_tokens = output_tokens + excluded.output_tokens,
  tokens_total = tokens_total + excluded.tokens_total,
  billed_micro = billed_micro + excluded.billed_micro,
  equivalent_micro = equivalent_micro + excluded.equivalent_micro,
  unpriced = unpriced + excluded.unpriced,
  estimated = estimated + excluded.estimated,
  provider_brand = excluded.provider_brand,
  provider_label = excluded.provider_label,
  model_label = excluded.model_label`;

/** The money split of one row, as the generated columns compute it (L21 §2.1). */
export function splitOf(cost: RowCost, source: UsageEventInput['source']) {
  return {
    billed: source === 'api' ? cost.costMicro : 0,
    equivalent: source === 'subscription' ? cost.costMicro : 0,
  };
}

export interface LedgerStatements {
  /** `false` when the idempotency key already exists. */
  insert(row: LedgerRow): boolean;
  idForKey(key: string): string | undefined;
}

export function prepareLedger(conn: Database.Database): LedgerStatements {
  const insertLocal = conn.prepare(INSERT_EVENT('(idempotency_key)'));
  // A host chose the id too, so either name may be taken (L21 §5.12 rule 4).
  const insertMirrored = conn.prepare(INSERT_EVENT(''));
  const upsertHourly = conn.prepare(UPSERT_HOURLY);
  const byKey = conn.prepare('select id from usage_events where idempotency_key = ?').pluck();

  return {
    insert(row) {
      const { event, counts, cost, local, mirrored } = row;
      const a = event.attribution ?? {};
      const inserted = (mirrored ? insertMirrored : insertLocal).run({
        id: row.id,
        origin: mirrored ? 'host' : 'local',
        mirrorFlag: mirrored?.flag ?? null,
        at: event.at,
        startedAt: event.startedAt,
        idempotencyKey: event.idempotencyKey,
        purpose: event.purpose,
        runtime: event.runtime,
        source: event.source,
        providerId: event.providerId,
        credentialId: event.credentialId,
        providerBrand: event.providerBrand,
        providerLabel: event.providerLabel,
        modelId: event.modelId,
        modelSlug: event.modelSlug,
        modelLabel: event.modelLabel,
        agentId: a.agentId ?? null,
        conversationId: a.conversationId ?? null,
        sessionId: a.sessionId ?? null,
        runId: a.runId ?? null,
        stepId: a.stepId ?? null,
        parentRunId: a.parentRunId ?? null,
        rootRunId: a.rootRunId ?? null,
        taskId: a.taskId ?? null,
        automationId: a.automationId ?? null,
        automationRunId: a.automationRunId ?? null,
        projectId: a.projectId ?? null,
        hostId: a.hostId ?? null,
        fallbackHop: event.fallbackHop ?? 0,
        calls: event.calls,
        ...counts,
        toolFeesJson: JSON.stringify(row.toolFees),
        costMicro: cost.costMicro,
        costSource: cost.costSource,
        priceRuleId: cost.priceRule?.id ?? null,
        priceRuleVersion: cost.priceRule?.version ?? null,
        priceTier: cost.tier,
        estimated: row.estimated ? 1 : 0,
        estimateReason: row.estimateReason,
        status: event.status,
        errorCode: event.errorCode ?? null,
        latencyMs: event.latencyMs ?? null,
        ttftMs: event.ttftMs ?? null,
        bucket: local.bucket,
        weekday: local.weekday,
      });
      if (inserted.changes === 0) return false;
      const split = splitOf(cost, event.source);
      upsertHourly.run({
        bucket: local.bucket,
        providerId: event.providerId ?? '',
        credentialId: event.credentialId ?? '',
        modelId: event.modelId,
        agentId: a.agentId ?? '',
        projectId: a.projectId ?? '',
        source: event.source,
        purpose: event.purpose,
        weekday: local.weekday,
        requests: event.calls ?? 1,
        cliTurns: event.calls === null ? 1 : 0,
        input: counts.input,
        cacheRead: counts.cacheRead,
        cacheWrite: counts.cacheWrite5m + counts.cacheWrite1h,
        output: counts.output,
        tokensTotal:
          counts.input +
          counts.cacheRead +
          counts.cacheWrite5m +
          counts.cacheWrite1h +
          counts.output,
        billed: split.billed ?? 0,
        equivalent: split.equivalent ?? 0,
        unpriced: cost.costMicro === null ? 1 : 0,
        estimated: row.estimated ? 1 : 0,
        providerBrand: event.providerBrand,
        providerLabel: event.providerLabel,
        modelLabel: event.modelLabel,
      });
      return true;
    },
    idForKey(key) {
      return byKey.get(key) as string | undefined;
    },
  };
}
