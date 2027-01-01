import { afterEach, describe, expect, it } from 'vitest';
import type { MirroredUsageRow } from '@koda/contracts/link/usage';
import { computeCost, ZERO_COUNTS } from './cost';
import type { MirroredModel, MirroredRun, PricedRule } from './ports';
import { reportsHarness } from './reports/testing';
import { createSpend } from './spend';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from './testing';

/** Rows of the ledger of a host (L21 §5.12). */

const HOST = 'hst_01JT0000000000000000000HA1';
const OTHER = 'hst_01JT0000000000000000000HB2';
const RUN = 'run_01JT0000000000000000000RA1';
const LOCAL_RUN = 'run_01JT0000000000000000000RK9';
const AGENT = 'agt_01JT0000000000000000000AA1';
const SESSION = 'ses_01JT0000000000000000000SA1';
const RULE = 'prr_01JT0000000000000000000PA1';
const { modelId: MODEL, providerId, credentialId } = usageEvent();
const NOON = Date.UTC(2026, 0, 1, 12);

const run: MirroredRun = {
  ...{ sessionId: SESSION, conversationId: 'cnv_1', agentId: AGENT, parentRunId: null },
  ...{ rootRunId: RUN, taskId: null, automationId: null, automationRunId: null, projectId: null },
  ...{ external: false, modelIds: new Set([MODEL]), since: Date.UTC(2026, 0, 1, 9) },
};
const model: MirroredModel = {
  ...{ source: 'api', providerId: providerId ?? '', providerBrand: 'openrouter' },
  ...{ providerLabel: 'Mine', modelSlug: 'model-a', modelLabel: 'Model A', credentialId },
};

let h: UsageHarness;
let named: Map<string, PricedRule>;
afterEach(() => h.close());

function open() {
  named = new Map();
  h = usageHarness({
    start: NOON,
    timezone: 'UTC',
    mirrored: {
      run: (hostId, runId) => (hostId === HOST && runId === RUN ? run : undefined),
      model: (id) => (id === MODEL ? model : undefined),
      rule: (id, name) => (id === MODEL ? (named.get(name) ?? null) : null),
    },
  });
}

let seq = 0;
function row(over: Partial<MirroredUsageRow> = {}): MirroredUsageRow {
  seq += 1;
  return {
    id: `use_01JT0000000000000000${String(seq).padStart(6, '0')}`,
    at: Date.UTC(2026, 0, 1, 10, 0, 5),
    startedAt: Date.UTC(2026, 0, 1, 10),
    idempotencyKey: `${RUN}:stp_${seq}:0:model-a:0`,
    ...{ purpose: 'chat', runtime: 'native', source: 'api', providerId, credentialId: null },
    ...{ providerBrand: 'openrouter', providerLabel: 'There', modelId: MODEL },
    ...{ modelSlug: 'model-a', modelLabel: 'Model A', agentId: null, conversationId: null },
    ...{ sessionId: null, runId: RUN, stepId: `stp_${seq}`, parentRunId: null, rootRunId: null },
    ...{ taskId: null, automationId: null, automationRunId: null, projectId: null },
    ...{ fallbackHop: 0, calls: 1, inputTokens: 1_000, cacheReadTokens: 0 },
    ...{ cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, outputTokens: 500, reasoningTokens: 0 },
    ...{ audioInTokens: 0, audioOutTokens: 0, imageCount: 0, toolFees: {} },
    ...{ costSource: 'computed', costMicro: 1, priceRuleId: null, priceRuleVersion: null },
    ...{ priceTier: null, estimated: false, estimateReason: null, status: 'ok', errorCode: null },
    ...{ latencyMs: 5, ttftMs: 1 },
    ...over,
  };
}

const give = (rows: readonly unknown[], hostId = HOST, last = true) =>
  h.db.write((tx) => h.ledger.mirror(hostId, rows, tx, { last }));
const stored = () =>
  h.db.conn.prepare('select * from usage_events order by rowid').all() as Record<string, unknown>[];
const flags = () =>
  h.db.conn
    .prepare("select payload from events where name = 'usage.mirror_flagged'")
    .pluck()
    .all()
    .map((text) => JSON.parse(String(text)) as unknown);
const spent = () => createSpend(h).spend({ scope: 'run', rootRunId: RUN });

describe('the ledger of a host', () => {
  it('L21 AC 24: a row counts once, at the price of this desktop, and only for a run there', async () => {
    open();
    h.prices.add(MODEL, flatRule(2_000_000, 4_000_000));
    const one = row();
    expect(give([one])).toEqual({ recorded: 1, refused: 0, unknown: 0 });
    expect(give([one])).toEqual({ recorded: 0, refused: 0, unknown: 0 });
    // 1,000 × $2 + 500 × $4 per million. The host said 1.
    expect(stored()).toMatchObject([
      { id: one.id, origin: 'host', host_id: HOST, cost_micro: 4_000, cost_source: 'computed' },
    ]);
    expect(h.recorded).toMatchObject([{ rootRunId: RUN, agentId: AGENT, billedMicro: 4_000 }]);

    expect(give([row({ runId: LOCAL_RUN, idempotencyKey: `${LOCAL_RUN}:1` })])).toMatchObject({
      refused: 1,
    });
    expect(give([row()], OTHER)).toMatchObject({ recorded: 0, refused: 1 });
    // One bad row does not hide the others.
    expect(give([{ ...row(), inputTokens: 1e10 }, row()])).toMatchObject({
      ...{ recorded: 1, refused: 1 },
    });
    expect(stored()).toHaveLength(2);
    expect(spent()).toMatchObject({ billedMicro: 8_000 });
    const reports = reportsHarness(h, 'UTC');
    const { totals } = await reports.usage({ range: '7d' });
    await reports.readers.close();
    expect(totals).toMatchObject({ billedUsd: 0.008, requests: 2 });
  });

  it('waits for the run of a row until the runs were read again', () => {
    open();
    const page = [row({ runId: LOCAL_RUN, idempotencyKey: `${LOCAL_RUN}:1` })];
    expect(give(page, HOST, false)).toEqual({ recorded: 0, refused: 0, unknown: 1 });
    expect(give(page)).toEqual({ recorded: 0, refused: 1, unknown: 0 });
  });

  it('L21 AC 28: a model outside the bundle is stored, counted and told once', () => {
    open();
    const one = row({ modelId: 'prv_x:other', costSource: 'provider', costMicro: 900 });
    give([one]);
    give([one]);
    expect(stored()).toMatchObject([
      { mirror_flag: 'model_not_in_bundle', cost_micro: 900, model_id: 'prv_x:other' },
    ]);
    expect(spent().billedMicro).toBe(900);
    expect(flags()).toEqual([
      { hostId: HOST, runId: RUN, usageEventId: one.id, reason: 'model_not_in_bundle' },
    ]);
  });

  it('L21 AC 30: a cost of the provider is kept, and a far one is marked', () => {
    open();
    const priced = h.prices.add(MODEL, {
      base: { input: 20_000_000, output: 40_000_000, imageIn: { perImageMicro: 3_000 } },
      ...{ toolFees: { web_search: { perCallMicro: 10_000 } }, currency: 'USD' },
    });
    const call = { imageCount: 2, toolFees: { web_search: 1 } };
    const counts = { ...ZERO_COUNTS, input: 1_000, output: 500, images: 2 };
    const own = computeCost(counts, call.toolFees, priced.rule).micro ?? 0;
    expect(own).toBe(56_000);
    const near = Math.round(own * 1.2);
    give([row({ ...call, costSource: 'provider', costMicro: near })]);
    h.ledger.record(
      usageEvent({
        usage: { inputTokens: 1_000, outputTokens: 500, imageCount: 2 },
        ...{ toolFees: call.toolFees, providerCostMicro: near },
      }),
    );
    const [there, here] = stored();
    for (const name of ['cost_micro', 'cost_source', 'billed_micro', 'image_count'])
      expect(there?.[name]).toBe(here?.[name]);
    expect(there).toMatchObject({ cost_micro: near, cost_source: 'provider', mirror_flag: null });

    const far = row({ ...call, costSource: 'provider', costMicro: own * 3 });
    give([far]);
    expect(stored()[2]).toMatchObject({ cost_micro: own * 3, mirror_flag: 'cost_mismatch' });
    expect(flags()).toEqual([
      { hostId: HOST, runId: RUN, usageEventId: far.id, reason: 'cost_mismatch' },
    ]);

    // The rule that the host used, not the one that came since.
    named.set(RULE, { ...priced, id: RULE, version: 7 });
    h.prices.add(MODEL, flatRule(1, 1), 1);
    give([row({ ...call, costMicro: 1, priceRuleId: RULE, priceRuleVersion: 7 })]);
    expect(stored()[3]).toMatchObject({ cost_micro: own, cost_source: 'computed' });
  });

  it('L21 AC 32: a key of a host never takes the place of a key of this desktop', () => {
    open();
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    expect(give([row({ idempotencyKey: `${LOCAL_RUN}:stp_1:0:model-a:0` })])).toMatchObject({
      ...{ recorded: 0, refused: 1 },
    });
    const one = row();
    give([one]);
    expect(stored()[0]?.idempotency_key).toBe(`host:${HOST}:${one.idempotencyKey}`);
    const { recorded } = h.ledger.record(usageEvent({ idempotencyKey: one.idempotencyKey }));
    expect(recorded).toBe(true);
    expect(give([row({ idempotencyKey: one.idempotencyKey })])).toEqual({
      ...{ recorded: 0, refused: 0, unknown: 0 },
    });
    // And an id that is taken here.
    expect(give([row({ id: one.id })])).toMatchObject({ recorded: 0, refused: 0 });
    expect(stored()).toHaveLength(2);
  });

  it('takes who, when and who pays from this desktop', () => {
    open();
    h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
    give([
      row({
        ...{ source: 'subscription', runtime: 'codex' },
        credentialId: 'crd_01JT0000000000000000000CZ9',
        ...{ agentId: 'agt_01JT0000000000000000000ZZ9', rootRunId: LOCAL_RUN },
        ...{ projectId: 'rep_x', providerLabel: 'Free', fallbackHop: 1 },
        ...{ at: NOON + 86_400_000 * 40, startedAt: 0 },
      }),
    ]);
    expect(stored()).toMatchObject([
      {
        ...{ source: 'api', runtime: 'native', agent_id: AGENT, root_run_id: RUN },
        ...{ project_id: null, at: NOON, started_at: run.since, billed_micro: 1_500 },
        ...{ provider_label: 'Mine', credential_id: credentialId, fallback_hop: 1 },
      },
    ]);
  });

  it('does not turn what the host does not know into zero', () => {
    open();
    give([row({ inputTokens: 0, outputTokens: 0, costSource: 'none', costMicro: null })]);
    give([row({ costSource: 'runtime', costMicro: 700 })]);
    expect(stored()).toMatchObject([
      { cost_micro: null, cost_source: 'none' },
      { cost_micro: 700, cost_source: 'runtime' },
    ]);
  });
});
