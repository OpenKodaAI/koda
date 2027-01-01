import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { isKodaError } from '../kernel';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from './testing';

/** `record` (L21 §3, §5.2, §5.3, §5.8): one row and its hourly projection per report. */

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

describe('record: purpose and validation', () => {
  it('L21 AC 2: a report without a purpose does not type-check and is refused at run time', () => {
    h = usageHarness();
    const { purpose, ...withoutPurpose } = usageEvent();
    expect(purpose).toBe('chat');
    // @ts-expect-error `purpose` is required (L21 §5.1).
    const call = () => h.ledger.record(withoutPurpose);
    expect(call).toThrow(expect.objectContaining({ code: 'core.internal' }));
    expect(count('usage_events')).toBe(0);
  });

  it('refuses a purpose outside the closed enum', () => {
    h = usageHarness();
    for (const purpose of ['precheck', 'summary', 'tool-model']) {
      const error = (() => {
        try {
          h.ledger.record({ ...usageEvent(), purpose } as unknown as UsageEventInput);
        } catch (e) {
          return e;
        }
      })();
      expect(isKodaError(error) && error.code).toBe('core.internal');
    }
  });
});

describe('record: cost', () => {
  it('computes from the rule in force when the call started and snapshots (id, version)', () => {
    h = usageHarness();
    const v1 = h.prices.add(MODEL, flatRule(1_000_000, 2_000_000));
    const startedAt = Date.UTC(2026, 0, 1, 10);
    h.prices.add(MODEL, flatRule(9_000_000, 9_000_000), startedAt + 1);
    const { usageEventId } = record({ startedAt, at: startedAt + 5_000 });
    expect(row(usageEventId)).toMatchObject({
      cost_micro: 1_000 + 1_000,
      cost_source: 'computed',
      price_rule_id: v1.id,
      price_rule_version: 1,
      price_tier: null,
    });
    expect(h.prices.lookups.at(-1)).toEqual({ modelId: MODEL, at: startedAt });
  });

  it('L21 AC 5: a provider-reported cost is stored as reported with cost_source provider', () => {
    h = usageHarness();
    h.prices.add(MODEL, flatRule(1_000_000, 2_000_000));
    const { usageEventId } = record({ providerBrand: 'openrouter', providerCostMicro: 1_234 });
    expect(row(usageEventId)).toMatchObject({
      cost_micro: 1_234,
      cost_source: 'provider',
      billed_micro: 1_234,
      price_rule_id: null,
    });
  });

  it('L21 AC 6: a subscription row holds the API-equivalent; an API row the billed cost', () => {
    h = usageHarness();
    h.prices.add(MODEL, flatRule(1_000_000, 2_000_000));
    const sub = row(
      record({ source: 'subscription', runtime: 'claude-cli', calls: null }).usageEventId,
    );
    expect(sub).toMatchObject({ cost_micro: 2_000, equivalent_micro: 2_000, billed_micro: 0 });
    const api = row(record({ source: 'api' }).usageEventId);
    expect(api).toMatchObject({ cost_micro: 2_000, billed_micro: 2_000, equivalent_micro: 0 });
  });

  it('L21 AC 7: a local row costs 0; an unpriced model stays null and counts as unpriced', () => {
    h = usageHarness();
    const local = row(record({ source: 'local', providerBrand: 'ollama' }).usageEventId);
    expect(local).toMatchObject({ cost_micro: 0, cost_source: 'computed', billed_micro: 0 });
    const unpriced = row(record({ source: 'api' }).usageEventId);
    expect(unpriced).toMatchObject({ cost_micro: null, cost_source: 'none', billed_micro: null });
    const api = hourly().find((r) => r.source === 'api');
    expect(api).toMatchObject({ unpriced: 1, billed_micro: 0, rows: 1 });
  });

  it('uses the runtime estimate when no rule prices the model', () => {
    h = usageHarness();
    const r = row(
      record({ runtime: 'claude-cli', source: 'subscription', calls: null, runtimeCostMicro: 900 })
        .usageEventId,
    );
    expect(r).toMatchObject({ cost_micro: 900, cost_source: 'runtime', equivalent_micro: 900 });
  });
});

describe('record: normalising and estimates', () => {
  it('clamps negative and fractional counts to 0 and logs the field names', () => {
    h = usageHarness();
    const r = row(
      record({ usage: { inputTokens: -5, outputTokens: 2.5, cacheReadTokens: 7 } }).usageEventId,
    );
    expect(r).toMatchObject({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 7 });
    const warn = h.sink.records.find((l) => l.msg === 'usage counts clamped to 0');
    expect(warn).toMatchObject({ fields: ['inputTokens', 'outputTokens'], purpose: 'chat' });
  });

  it('L21 AC 8: an aborted call without usage takes the estimator counts, estimated aborted', () => {
    h = usageHarness({
      estimator: { estimate: () => ({ inputTokens: 1_200, outputTokens: 80 }) },
    });
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    const r = row(record({ usage: null, status: 'aborted' }).usageEventId);
    expect(r).toMatchObject({
      input_tokens: 1_200,
      output_tokens: 80,
      estimated: 1,
      estimate_reason: 'aborted',
      status: 'aborted',
      cost_micro: 1_280,
      cost_source: 'computed',
    });
    expect(hourly()[0]).toMatchObject({ estimated: 1 });
  });

  it('marks a completed call without usage no-usage, and keeps the caller reason', () => {
    h = usageHarness({ estimator: { estimate: () => ({ inputTokens: 10 }) } });
    expect(row(record({ usage: null }).usageEventId).estimate_reason).toBe('no-usage');
    const partial = row(
      record({ usage: { inputTokens: 5 }, estimateReason: 'partial' }).usageEventId,
    );
    expect(partial).toMatchObject({ estimated: 1, estimate_reason: 'partial', input_tokens: 5 });
    const aborted = row(record({ status: 'aborted', usage: { inputTokens: 5 } }).usageEventId);
    expect(aborted).toMatchObject({ estimated: 0, estimate_reason: null });
  });

  it('keeps the cost unknown when nothing can count a call without usage', () => {
    h = usageHarness();
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    const r = row(
      record({ usage: null, status: 'error', errorCode: 'provider.timeout' }).usageEventId,
    );
    expect(r).toMatchObject({
      estimated: 1,
      cost_micro: null,
      cost_source: 'none',
      tokens_total: 0,
    });
  });

  it('adv-m3 renderer #2: a rejected call (zero usage) is never estimated from the prompt and costs 0, priced or not', () => {
    h = usageHarness({
      estimator: { estimate: () => ({ inputTokens: 100_000, outputTokens: 0 }) },
    });
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    const rejected = row(
      record({ usage: {}, status: 'error', errorCode: 'provider.rate_limited' }).usageEventId,
    );
    expect(rejected).toMatchObject({
      tokens_total: 0,
      estimated: 0,
      cost_micro: 0,
      status: 'error',
    });
    const unpriced = row(
      record({ modelId: 'prv_x:unpriced', usage: {}, status: 'error' }).usageEventId,
    );
    expect(unpriced).toMatchObject({ tokens_total: 0, cost_micro: 0, cost_source: 'computed' });
    expect(hourly().reduce((n, r) => n + Number(r.unpriced), 0)).toBe(0);
  });

  it('stores only well-formed tool fees', () => {
    h = usageHarness();
    const r = row(
      record({ toolFees: { web_search: 2, code_execution_seconds: 1.5, x: 0.5 } }).usageEventId,
    );
    expect(JSON.parse(r.tool_fees_json)).toEqual({ web_search: 2, code_execution_seconds: 1.5 });
  });

  it('L21 §5.2: an absurd seconds fee is clamped, not a RangeError from the cost arithmetic', () => {
    h = usageHarness();
    h.prices.add(MODEL, {
      ...flatRule(1_000_000, 1_000_000),
      toolFees: { code_execution: { perHourMicro: 50_000 } },
    });
    const id = record({ toolFees: { code_execution_seconds: Number.MAX_VALUE } }).usageEventId;
    expect(JSON.parse(row(id).tool_fees_json)).toEqual({});
    expect(row(id).cost_source).toBe('computed');
  });

  it('L21 §5.2: a time past the Date range is refused at validation, not stored', () => {
    h = usageHarness();
    for (const over of [{ at: 9e15 }, { startedAt: 9e15 }]) {
      const error = (() => {
        try {
          record(over);
        } catch (e) {
          return e;
        }
      })();
      expect(isKodaError(error) && error.code).toBe('core.internal');
    }
    expect(count('usage_events')).toBe(0);
  });
});
