import type { openDb } from '../../src/core/db';
import { localBucket } from '../../src/core/usage/buckets';
import { idOf, type SeedSpec } from './spec';

const BATCH = 5_000;
const YEAR = 365 * 86_400_000;
const MODELS = 7;
/** Calls of one agent and model in a row: a million calls make about 60,000 hours (L21 §8). */
const CALLS = 16;

/** A year of the ledger, busier near its end, and the hourly rows that its writer would make. */
export function insertUsage(
  db: ReturnType<typeof openDb>,
  random: () => number,
  spec: SeedSpec,
  now: number,
): void {
  const provider = idOf('prv', 1);
  const event = db.conn.prepare(
    `insert into usage_events (id, at, started_at, idempotency_key, purpose, runtime, source,
       provider_id, provider_brand, provider_label, model_id, model_slug, model_label, agent_id,
       conversation_id, calls, input_tokens, cache_read_tokens, output_tokens, cost_micro,
       cost_source, status, latency_ms, ttft_ms, local_bucket, local_weekday)
     values (@id, @at, @at - 900, @id, @purpose, 'native', 'api', '${provider}', 'openai', 'Work',
       '${provider}:' || @model, @model, @model, @agent, @conversation, 1, @input, @input * 3,
       @output, @input * 2 + @output * 8, 'computed', 'ok', 900, 250, @bucket, @weekday)`,
  );
  for (let start = 0; start < spec.ledger; start += BATCH)
    db.write(() => {
      for (let n = start; n < Math.min(start + BATCH, spec.ledger); n++) {
        const work = Math.floor(n / CALLS);
        const at = Math.floor(now - (1 - (n + 1) / spec.ledger) ** 1.5 * YEAR);
        event.run({
          id: idOf('use', n + 1),
          at,
          purpose: work % 5 ? 'chat' : 'title',
          model: `model-${String(1 + (work % MODELS))}`,
          agent: idOf('agt', 1 + (work % spec.agents)),
          conversation: idOf('cnv', 1 + (work % spec.conversations)),
          input: 500 + Math.floor(random() * 9_000),
          output: Math.floor(random() * 2_000),
          ...localBucket(at, 'UTC'),
        });
      }
    });
  db.write(() => {
    db.conn.exec(HOURLY);
    // Without this row a Core would move every call to the zone of the computer first (L21 §5.6).
    db.conn.exec("insert into usage_projection_state (id, zone) values (1, 'UTC')");
  });
}

const HOURLY = `
insert into usage_hourly (local_bucket, provider_id, model_id, agent_id, source, purpose,
  local_weekday, "rows", requests, input_tokens, cache_read_tokens, output_tokens, tokens_total,
  billed_micro, provider_brand, provider_label, model_label)
select local_bucket, provider_id, model_id, agent_id, source, purpose, min(local_weekday), count(*),
  sum(calls), sum(input_tokens), sum(cache_read_tokens), sum(output_tokens), sum(tokens_total),
  sum(billed_micro), min(provider_brand), min(provider_label), min(model_label)
from usage_events
group by local_bucket, provider_id, model_id, agent_id, source, purpose`;
