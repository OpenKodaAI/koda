import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from './testing';

/** `record` (L21 §3, §5.2, §5.6): replays, the bus event, the coalesced topic and local buckets. */

let h: UsageHarness;
afterEach(() => h.close());

const MODEL = usageEvent().modelId;

interface EventRow {
  id: string;
  purpose: string;
  source: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  tokens_total: number;
  cost_micro: number | null;
  cost_source: string;
  billed_micro: number | null;
  equivalent_micro: number | null;
  price_rule_id: string | null;
  price_rule_version: number | null;
  price_tier: number | null;
  estimated: number;
  estimate_reason: string | null;
  status: string;
  local_bucket: string;
  local_weekday: number;
  tool_fees_json: string;
}

function row(id: string): EventRow {
  return h.db.conn.prepare('select * from usage_events where id = ?').get(id) as EventRow;
}

function count(table: string): number {
  return h.db.conn.prepare(`select count(*) from ${table}`).pluck().get() as number;
}

function hourly() {
  return h.db.conn.prepare('select * from usage_hourly order by local_bucket').all() as Record<
    string,
    unknown
  >[];
}

function record(over: Partial<UsageEventInput> = {}) {
  return h.ledger.record(usageEvent(over));
}

describe('record: idempotency, events and the topic', () => {
  it('ignores a replayed idempotency key: one row, unchanged projection, one event', () => {
    h = usageHarness();
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    const event = usageEvent();
    const first = h.ledger.record(event);
    const before = hourly();
    const again = h.ledger.record({ ...event, usage: { inputTokens: 99_999 } });
    expect(again).toEqual({ usageEventId: first.usageEventId, recorded: false });
    expect(count('usage_events')).toBe(1);
    expect(hourly()).toEqual(before);
    expect(h.recorded).toHaveLength(1);
  });

  it('emits usage.recorded after commit with the split, never a sum', () => {
    h = usageHarness();
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    const { usageEventId } = record({
      attribution: {
        agentId: 'agt_01JT0000000000000000000AG1',
        runId: 'run_1',
        rootRunId: 'run_1',
      },
    });
    expect(h.recorded).toEqual([
      {
        usageEventId,
        runId: 'run_1',
        rootRunId: 'run_1',
        agentId: 'agt_01JT0000000000000000000AG1',
        billedMicro: 1_500,
        equivalentMicro: 0,
      },
    ]);
  });

  it('rejects attribution the usage.recorded payload could not carry, before any row', () => {
    h = usageHarness();
    const bad = [
      { agentId: 'not-an-agent-id' },
      { runId: 'r'.repeat(65) },
      { conversationId: 'c'.repeat(65) },
    ];
    for (const attribution of bad) {
      expect(() => record({ attribution } as Partial<UsageEventInput>)).toThrow();
    }
    expect(count('usage_events')).toBe(0);
    expect(h.recorded).toHaveLength(0);
  });

  it('writes inside the caller transaction: a rollback leaves no row and no event', () => {
    h = usageHarness();
    expect(() =>
      h.db.write((tx) => {
        h.ledger.record(usageEvent(), tx);
        throw new Error('caller failed');
      }),
    ).toThrow();
    expect(count('usage_events')).toBe(0);
    expect(count('usage_hourly')).toBe(0);
    expect(h.recorded).toHaveLength(0);
  });

  it('coalesces the usage topic to one feed row per second', () => {
    h = usageHarness();
    const usageRows = () =>
      h.db.conn.prepare("select count(*) from change_feed where topic = 'usage'").pluck().get();
    record();
    expect(usageRows()).toBe(1);
    record();
    record();
    expect(usageRows()).toBe(1);
    h.clock.advance(999);
    expect(usageRows()).toBe(1);
    h.clock.advance(1);
    expect(usageRows()).toBe(2);
    h.clock.advance(5_000);
    record();
    expect(usageRows()).toBe(3);
    record();
    h.ledger.close();
    expect(usageRows()).toBe(4);
    expect(h.clock.pendingTimers()).toBe(0);
  });
});

describe('record: local buckets (L21 §5.6)', () => {
  const bucketOf = (at: number) => {
    const r = row(record({ startedAt: at, at }).usageEventId);
    return [r.local_bucket, r.local_weekday];
  };

  it('uses the timezone setting, and the machine zone when it is auto', () => {
    h = usageHarness({ zone: 'Asia/Tokyo' });
    const at = Date.UTC(2026, 0, 4, 20, 30); // Sunday 20:30 UTC
    expect(bucketOf(at)).toEqual(['2026-01-05T05', 0]); // Monday in Tokyo
    h.setTimezone('America/Sao_Paulo');
    expect(bucketOf(at)).toEqual(['2026-01-04T17', 6]);
    h.setTimezone('Mars/Olympus');
    expect(bucketOf(at)).toEqual(['2026-01-05T05', 0]);
  });

  it('maps both clock hours of a DST fall-back to one bucket and skips the spring-forward hour', () => {
    h = usageHarness({ timezone: 'Europe/Lisbon' });
    // 2026-10-25: 02:00 WEST → 01:00 WET.
    expect(bucketOf(Date.UTC(2026, 9, 25, 0, 30))).toEqual(['2026-10-25T01', 6]);
    expect(bucketOf(Date.UTC(2026, 9, 25, 1, 30))).toEqual(['2026-10-25T01', 6]);
    expect(hourly().filter((r) => r.local_bucket === '2026-10-25T01')[0]).toMatchObject({
      rows: 2,
    });
    // 2026-03-29: 01:00 WET → 02:00 WEST; no 01 bucket.
    expect(bucketOf(Date.UTC(2026, 2, 29, 0, 59))).toEqual(['2026-03-29T00', 6]);
    expect(bucketOf(Date.UTC(2026, 2, 29, 1, 0))).toEqual(['2026-03-29T02', 6]);
  });
});

describe('maxNextCallCost', () => {
  it('L21 AC 12: §5.3 on (input, max output) at the current rule; null unpriced; 0 local', () => {
    h = usageHarness({ localModels: { isLocal: (id) => id.startsWith('local:') } });
    h.prices.add(MODEL, {
      base: { input: 3_000_000, output: 15_000_000 },
      tiers: [{ aboveTokens: 200_000, price: { input: 6_000_000, output: 22_500_000 } }],
      currency: 'USD',
    });
    expect(h.ledger.maxNextCallCost(MODEL, 10_000, 4_000)).toEqual({ micro: 30_000 + 60_000 });
    expect(h.ledger.maxNextCallCost(MODEL, 250_000, 4_000)).toEqual({ micro: 1_500_000 + 90_000 });
    expect(h.ledger.maxNextCallCost('prv_x:unpriced', 10, 10)).toEqual({ micro: null });
    expect(h.ledger.maxNextCallCost('local:llama', 10, 10)).toEqual({ micro: 0 });
  });

  it('reads the rule in force now', () => {
    h = usageHarness();
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    h.prices.add(MODEL, flatRule(2_000_000, 2_000_000), h.clock.now() + 10);
    expect(h.ledger.maxNextCallCost(MODEL, 100, 0).micro).toBe(100);
    h.clock.advance(10);
    expect(h.ledger.maxNextCallCost(MODEL, 100, 0).micro).toBe(200);
  });
});
