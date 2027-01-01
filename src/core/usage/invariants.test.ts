import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  USAGE_PURPOSES,
  USAGE_RUNTIMES,
  USAGE_SOURCES,
  type UsageEventInput,
} from '@koda/contracts/entities/usage';
import { USAGE_TOPIC_INTERVAL_MS } from './topic';
import { usageEvent, usageHarness, type UsageHarness } from './testing';
import { FLAT, MODELS, ROWS, TIERED, generated } from './testing-ledger';

/**
 * L21 §5.10 over a generated ledger (≥ 10,000 rows across every purpose, source and runtime,
 * tiers, unpriced models, provider and runtime costs, estimated and clamped rows, CLI per-turn
 * rows, two time zones and their DST days). M2 has one producer, so these rows stand in for every
 * later one (M2 breakdown §6 item 24). Invariants 1–4, 6, 8 and 11 need reports or `spend` (M8).
 */

let h: UsageHarness;
const events: UsageEventInput[] = [];

function recordAll(batch: readonly UsageEventInput[]): void {
  for (let from = 0; from < batch.length; from += 500)
    h.db.write((tx) => {
      for (const event of batch.slice(from, from + 500)) h.ledger.record(event, tx);
    });
  // Exercise the durable projection and leave no bulk WAL merge for the Windows close hook.
  h.clock.advance(USAGE_TOPIC_INTERVAL_MS);
  expect(h.db.conn.pragma('wal_checkpoint(TRUNCATE)')).toEqual([
    { busy: 0, log: 0, checkpointed: 0 },
  ]);
}

/** `usage_hourly` rebuilt from scratch out of `usage_events` (L21 §2.3 definitions). */
const REBUILT = `
with latest as (
  select e.* from usage_events e
  where e.rowid = (
    select max(x.rowid) from usage_events x
    where x.local_bucket = e.local_bucket and ifnull(x.provider_id, '') = ifnull(e.provider_id, '')
      and ifnull(x.credential_id, '') = ifnull(e.credential_id, '') and x.model_id = e.model_id
      and ifnull(x.agent_id, '') = ifnull(e.agent_id, '') and ifnull(x.project_id, '') = ifnull(e.project_id, '')
      and x.source = e.source and x.purpose = e.purpose))
select g.*, l.provider_brand, l.provider_label, l.model_label from (
  select local_bucket, ifnull(provider_id, '') as provider_id, ifnull(credential_id, '') as credential_id,
    model_id, ifnull(agent_id, '') as agent_id, ifnull(project_id, '') as project_id, source, purpose,
    min(local_weekday) as local_weekday, count(*) as "rows", sum(coalesce(calls, 1)) as requests,
    sum(calls is null) as cli_turns, sum(input_tokens) as input_tokens,
    sum(cache_read_tokens) as cache_read_tokens,
    sum(cache_write_5m_tokens + cache_write_1h_tokens) as cache_write_tokens,
    sum(output_tokens) as output_tokens, sum(tokens_total) as tokens_total,
    ifnull(sum(billed_micro), 0) as billed_micro, ifnull(sum(equivalent_micro), 0) as equivalent_micro,
    sum(cost_micro is null) as unpriced, sum(estimated) as estimated
  from usage_events group by 1, 2, 3, 4, 5, 6, 7, 8) g
join latest l on l.local_bucket = g.local_bucket and ifnull(l.provider_id, '') = g.provider_id
  and ifnull(l.credential_id, '') = g.credential_id and l.model_id = g.model_id
  and ifnull(l.agent_id, '') = g.agent_id and ifnull(l.project_id, '') = g.project_id
  and l.source = g.source and l.purpose = g.purpose
order by 1, 2, 3, 4, 5, 6, 7, 8`;

const HOURLY = 'select * from usage_hourly order by 1, 2, 3, 4, 5, 6, 7, 8';

const all = (sql: string) => h.db.conn.prepare(sql).all();

function sums() {
  return all(`select purpose, count(*) as n, ifnull(sum(billed_micro), 0) as billed,
    ifnull(sum(equivalent_micro), 0) as equivalent, sum(tokens_total) as tokens
    from usage_events group by purpose order by purpose`);
}

beforeAll(() => {
  h = usageHarness({
    timezone: 'Europe/Lisbon',
    estimator: {
      estimate: (e) => ({ inputTokens: e.idempotencyKey.length * 10, outputTokens: 7 }),
    },
  });
  h.prices.add(MODELS.tiered, TIERED);
  h.prices.add(MODELS.flat, FLAT);
  h.prices.add(MODELS.device, { base: { input: 20_000, output: 0 }, currency: 'USD' });
  for (let i = 0; i < ROWS; i++) events.push(generated(i));
  recordAll(events.slice(0, ROWS / 2));
  h.setTimezone('America/New_York');
  recordAll(events.slice(ROWS / 2));
}, 120_000);
afterAll(() => h.close());

describe('generated ledger (L21 §5.10)', () => {
  it('covers every purpose, source and runtime, both zones, tiers, nulls and estimates', () => {
    const distinct = (col: string) =>
      h.db.conn.prepare(`select distinct ${col} from usage_events order by 1`).pluck().all();
    expect(h.db.conn.prepare('select count(*) from usage_events').pluck().get()).toBe(ROWS);
    expect(distinct('purpose')).toEqual([...USAGE_PURPOSES].sort());
    expect(distinct('source')).toEqual([...USAGE_SOURCES].sort());
    expect(distinct('runtime')).toEqual([...USAGE_RUNTIMES].sort());
    expect(distinct('cost_source')).toEqual(['computed', 'none', 'provider', 'runtime']);
    expect(distinct('price_tier')).toEqual([null, 0]);
    expect(distinct('estimate_reason')).toEqual([null, 'aborted', 'no-usage', 'partial']);
    expect(distinct('calls')).toEqual([null, 1]);
    expect(distinct('fallback_hop')).toEqual([0, 1, 2]);
    // Both DST transitions of both zones produced rows; fall-back buckets merge two hours.
    const buckets = distinct('local_bucket') as string[];
    expect(buckets).toContain('2026-10-25T01'); // Lisbon fall-back
    expect(buckets).not.toContain('2026-03-29T01'); // Lisbon spring-forward gap
    expect(buckets.some((b) => b.startsWith('2026-11-01T'))).toBe(true);
    expect(buckets).not.toContain('2026-03-08T02'); // New York spring-forward gap
  });

  it('L21 AC 14 (projection): usage_hourly equals its rebuild from usage_events, row for row', () => {
    expect(all(HOURLY)).toEqual(all(REBUILT));
  });

  it('L21 AC 14 invariant 5: per purpose, raw billed, equivalent and count equal the hourly sums', () => {
    const raw = all(`select purpose, ifnull(sum(billed_micro), 0) as billed,
      ifnull(sum(equivalent_micro), 0) as equivalent, count(*) as n from usage_events
      group by purpose order by purpose`);
    const projected = all(`select purpose, sum(billed_micro) as billed,
      sum(equivalent_micro) as equivalent, sum("rows") as n from usage_hourly
      group by purpose order by purpose`);
    expect(projected).toEqual(raw);
    expect(raw).toHaveLength(USAGE_PURPOSES.length);
  });

  it('L21 AC 14 invariant 7: billed is the api cost and equivalent the subscription cost, never both', () => {
    const one = (sql: string) => h.db.conn.prepare(sql).pluck().get();
    expect(one('select sum(billed_micro) from usage_events')).toBe(
      one("select sum(cost_micro) from usage_events where source = 'api'"),
    );
    expect(one('select sum(equivalent_micro) from usage_events')).toBe(
      one("select sum(cost_micro) from usage_events where source = 'subscription'"),
    );
    expect(one('select sum(billed_micro) from usage_hourly')).toBe(
      one("select ifnull(sum(cost_micro), 0) from usage_events where source = 'api'"),
    );
    expect(
      one('select count(*) from usage_events where billed_micro > 0 and equivalent_micro > 0'),
    ).toBe(0);
    expect(
      one("select count(*) from usage_events where source = 'local' and cost_micro != 0"),
    ).toBe(0);
  });

  it('L21 AC 14 invariant 9: replaying every record leaves every sum unchanged', () => {
    const before = { sums: sums(), hourly: all(HOURLY) };
    const seen = h.recorded.length;
    recordAll(events);
    expect(sums()).toEqual(before.sums);
    expect(all(HOURLY)).toEqual(before.hourly);
    expect(h.recorded.length).toBe(seen);
  });

  it('L21 AC 14 invariant 10: a new price-rule version never changes cost_micro of stored rows', () => {
    const snapshot = () =>
      all('select id, cost_micro, price_rule_id, price_rule_version from usage_events order by id');
    const before = snapshot();
    const v2 = h.prices.add(MODELS.tiered, {
      ...TIERED,
      base: { ...TIERED.base, input: 9_000_000 },
    });
    const later = Array.from({ length: 50 }, (_, i) =>
      usageEvent({ idempotencyKey: `run_after:${i}:0:tiered:0`, modelId: MODELS.tiered }),
    );
    recordAll(later);
    const ids = new Set(before.map((r) => (r as { id: string }).id));
    expect(snapshot().filter((r) => ids.has((r as { id: string }).id))).toEqual(before);
    const fresh = h.db.conn
      .prepare(
        "select distinct price_rule_version from usage_events where idempotency_key like 'run_after:%' and cost_source = 'computed'",
      )
      .pluck()
      .all();
    expect(fresh).toEqual([v2.version]);
    expect(all(HOURLY)).toEqual(all(REBUILT));
  });
});
