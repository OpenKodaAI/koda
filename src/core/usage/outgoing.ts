import * as z from 'zod';
import type { Db } from '../db';

const Json = z.json();
type Json = z.infer<typeof Json>;

/**
 * The ledger of a host, for the desktop that gave it the work (L21 §5.12, L24b §5.16). Rows leave
 * in the order of their insert. A cursor is the place of the last row with its id: the clean-up of
 * old rows may give a place to another row, and then the id finds the way.
 */
export interface UsagePage {
  rows: Record<string, Json>[];
  cursor: string | null;
}
export interface OutgoingUsage {
  after(cursor: string | undefined, limit: number): UsagePage;
  /** The place of the newest row. */
  head(): number;
}

/** The key of a summary begins with its purpose, and the desktop wants the run there (§5.12). */
const COLUMNS = `
  rowid as place, id, at, started_at as startedAt,
  case when substr(idempotency_key, 1, length(run_id) + 1) = run_id || ':'
    then idempotency_key else run_id || ':' || idempotency_key end as idempotencyKey,
  purpose, runtime, source, provider_id as providerId, credential_id as credentialId,
  provider_brand as providerBrand, provider_label as providerLabel, model_id as modelId,
  model_slug as modelSlug, model_label as modelLabel, agent_id as agentId,
  conversation_id as conversationId, session_id as sessionId, run_id as runId, step_id as stepId,
  parent_run_id as parentRunId, root_run_id as rootRunId, task_id as taskId,
  automation_id as automationId, automation_run_id as automationRunId, project_id as projectId,
  fallback_hop as fallbackHop, calls, input_tokens as inputTokens,
  cache_read_tokens as cacheReadTokens, cache_write_5m_tokens as cacheWrite5mTokens,
  cache_write_1h_tokens as cacheWrite1hTokens, output_tokens as outputTokens,
  reasoning_tokens as reasoningTokens, audio_in_tokens as audioInTokens,
  audio_out_tokens as audioOutTokens, image_count as imageCount, tool_fees_json as toolFees,
  cost_source as costSource, cost_micro as costMicro, price_rule_id as priceRuleId,
  price_rule_version as priceRuleVersion, price_tier as priceTier, estimated,
  estimate_reason as estimateReason, status, error_code as errorCode, latency_ms as latencyMs,
  ttft_ms as ttftMs`;

export function createOutgoingUsage(db: Db): OutgoingUsage {
  const page = db.conn.prepare(
    `select ${COLUMNS} from usage_events
      where rowid > ? and run_id is not null order by rowid limit ?`,
  );
  const placeOf = db.conn.prepare('select rowid from usage_events where id = ?').pluck();
  const head = db.conn.prepare('select coalesce(max(rowid), 0) from usage_events').pluck();

  /** From the start when the row is gone. What the desktop has already changes nothing there. */
  function startOf(cursor: string | undefined): number {
    const id = cursor?.split('.')[1];
    return id === undefined ? 0 : ((placeOf.get(id) as number | undefined) ?? 0);
  }

  return {
    after(cursor, limit) {
      const found = page.all(startOf(cursor), limit) as (Record<string, string | number | null> & {
        place: number;
        id: string;
      })[];
      const last = found.at(-1);
      return {
        rows: found.map(({ place: _place, toolFees, estimated, ...row }) => ({
          ...row,
          toolFees: Json.parse(JSON.parse(String(toolFees))),
          estimated: estimated === 1,
        })),
        cursor: last ? `${last.place}.${last.id}` : (cursor ?? null),
      };
    },
    head: () => head.get() as number,
  };
}
