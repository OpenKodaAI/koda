import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { isKodaError } from '../../kernel';
import { AGENT, fakeVault, seedBase, seedRun, tid } from '../approvals/testing';
import { fakeCovered } from '../kill-switch/testing';
import { createNarrowings } from '../kill-switch/covered';
import { createBudgetStore } from './store';
import { CLAMP_FLOOR_TOKENS } from './evaluate';
import { localDay } from './periods';
import { createBudgets, type BudgetsService } from './service';
import { fakeCost, fakeSpend } from './testing';

const USD = 1_000_000;
const DAY = 86_400_000;
const RUN_BUDGET = 'bud_00000000000000000000000001';
const DAY_BUDGET = 'bud_00000000000000000000000002';
const ROOT = tid('run', 1);
const PRICED = 'prv_1:priced';

let t: MigratedTestDb;
let vault: ReturnType<typeof fakeVault>;
let covered: ReturnType<typeof fakeCovered>;
let spend: ReturnType<typeof fakeSpend>;
let cost: ReturnType<typeof fakeCost>;
let budgets: BudgetsService;

function build(): BudgetsService {
  return createBudgets({
    db: t.db,
    feed: t.feed,
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    covered,
    vault,
    cost,
    spend,
    zone: { zone: () => 'UTC' },
  });
}

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  vault = fakeVault(true);
  covered = fakeCovered(() => vault.state.unlocked);
  spend = fakeSpend();
  cost = fakeCost();
  // $75/M output, $3/M input (µUSD per token).
  cost.price(PRICED, 3, 75);
  budgets = build();
});
afterEach(() => {
  budgets.stop();
  t.close();
});

const today = () => localDay(t.clock.now(), 'UTC');
const events = (name: string) =>
  t.db.conn.prepare('select payload from events where name = ?').pluck().all(name) as string[];
const call = (modelId: string, inputTokens = 1_000, maxOutputTokens = 64_000) => ({
  rootRunId: ROOT,
  agentId: AGENT,
  modelId,
  inputTokens,
  maxOutputTokens,
});

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (error) {
    return isKodaError(error) ? error.code : String(error);
  }
  return undefined;
}

describe('seeded rows and the view', () => {
  it('lists the seeded run and agent-day rows; spend is unknown without Spend', () => {
    budgets = createBudgets({
      db: t.db,
      feed: t.feed,
      events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
      clock: t.clock,
      ids: t.ids,
      logger: t.logger,
      covered,
      vault,
      cost,
      spend: undefined,
      zone: { zone: () => 'UTC' },
    });
    const rows = budgets.list({ agentId: AGENT });
    const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
    expect(sorted.map((r) => [r.id, r.scope, r.basis, r.seeded])).toEqual([
      [RUN_BUDGET, 'run', 'equivalent', true],
      [DAY_BUDGET, 'agent-day', 'billable', true],
    ]);
    expect(rows.find((r) => r.id === RUN_BUDGET)).toMatchObject({
      limitMicroUsd: 5 * USD,
      limitTokens: 2_000_000,
    });
    expect(rows.every((r) => r.spentMicroUsd === null)).toBe(true);
  });

  it('L09 AC 42: an api row of $1 and a subscription row of $2 count $1 billable and $3 equivalent', async () => {
    spend.set(
      { scope: 'workspace-month', month: today().slice(0, 7) },
      { billedMicro: 1 * USD, equivalentMicro: 2 * USD },
    );
    const billable = await budgets.set(
      { scope: 'workspace-month', limitMicroUsd: 100 * USD, basis: 'billable' },
      'local-desktop',
    );
    expect(billable.value.spentMicroUsd).toBe(1 * USD);
    const equivalent = await budgets.set(
      { scope: 'workspace-month', limitMicroUsd: 100 * USD, basis: 'equivalent' },
      'local-desktop',
    );
    expect(equivalent.value.spentMicroUsd).toBe(3 * USD);
  });
});

describe('verified budget reads', () => {
  it('compares a replacement row with a verified missing budget before evaluating a call', () => {
    t.db.conn
      .prepare("update budgets set id = 'bud_00000000000000000000000009' where id = ?")
      .run(RUN_BUDGET);
    const store = createBudgetStore(t.db, createNarrowings(t.db), undefined, () => [
      {
        id: RUN_BUDGET,
        scope: 'run',
        agent_id: null,
        limit_micro_usd: 1_000_000,
        limit_tokens: 2_000_000,
        basis: 'equivalent',
        warn_ratio: 0.8,
        enabled: 1,
      },
    ]);
    expect(store.effective('run', AGENT)).toMatchObject({
      id: RUN_BUDGET,
      limitMicroUsd: 1_000_000,
    });
  });

  it.each([null, undefined, {}, { enabled: 2 }, { warn_ratio: 1 }, { limit_tokens: 1 }])(
    'falls back to the stricter limits when verification returns %j',
    (invalid) => {
      t.db.conn
        .prepare(
          "update budgets set limit_micro_usd = 900000000, limit_tokens = 200000, basis = 'billable', warn_ratio = 0.9, enabled = 0 where id = ?",
        )
        .run(RUN_BUDGET);
      const store = createBudgetStore(t.db, createNarrowings(t.db), (id) => {
        if (!invalid || !Object.keys(invalid).length) return invalid;
        return {
          ...(t.db.conn.prepare('select * from budgets where id = ?').get(id) as object),
          ...invalid,
        };
      });
      expect(store.effective('run', AGENT)).toMatchObject({
        limitMicroUsd: 5 * USD,
        limitTokens: 200_000,
        basis: 'equivalent',
        enabled: true,
        warnRatio: 0.8,
      });
    },
  );
});

describe('reported CLI spend', () => {
  const cli = { ...call(PRICED, 0, 0), externalRuntime: true as const };
  it('L09 AC 42, L05 AC 11: subscription money consumes a root run, its extension and only equivalent periods', async () => {
    seedRun(t.db, ROOT);
    const root = { scope: 'run', rootRunId: ROOT } as const;
    spend.set(root, { billedMicro: USD, equivalentMicro: 4 * USD - 1 });
    expect(budgets.evaluate({ ...cli, maxOutputTokens: 64000 })).toMatchObject({ kind: 'ok' });
    spend.set(root, { billedMicro: USD, equivalentMicro: 4 * USD });
    const day = { scope: 'agent-day', agentId: AGENT, day: today() } as const;
    spend.set(day, { equivalentMicro: 25 * USD });
    expect(budgets.evaluate(cli)).toEqual({ kind: 'approval', budgetId: RUN_BUDGET });
    t.db.write((tx) => budgets.extendRun({ rootRunId: ROOT, agentId: AGENT }, tx));
    expect(budgets.evaluate(cli).kind).toBe('ok');
    spend.set(root, { equivalentMicro: 10 * USD });
    expect(budgets.evaluate(cli).kind).toBe('approval');
    spend.set(day, { billedMicro: 25 * USD });
    expect(budgets.evaluate(cli)).toEqual({
      kind: 'hold',
      scope: 'agent-day',
      budgetId: DAY_BUDGET,
    });
    spend.set(day, { billedMicro: 0 });
    await budgets.set(
      { scope: 'workspace-month', limitMicroUsd: USD, basis: 'equivalent' },
      'local-desktop',
    );
    spend.set({ scope: 'workspace-month', month: today().slice(0, 7) }, { equivalentMicro: USD });
    expect(budgets.evaluate(cli)).toMatchObject({ kind: 'hold', scope: 'workspace-month' });
  });
  it('L09 §5.13: unpriced tokens use the same extension and ignore a zero-cost next call', () => {
    seedRun(t.db, ROOT);
    const root = { scope: 'run', rootRunId: ROOT } as const;
    spend.set(root, { tokens: 2_000_000 });
    expect(budgets.evaluate(cli).kind).toBe('approval');
    t.db.write((tx) => budgets.extendRun({ rootRunId: ROOT, agentId: AGENT }, tx));
    expect(budgets.evaluate(cli).kind).toBe('ok');
    spend.set(root, { tokens: 4_000_000 });
    expect(budgets.evaluate(cli).kind).toBe('approval');
  });
});

describe('pre-call evaluation', () => {
  it('L09 AC 44: with $1 spent the call is clamped to fit and raises no approval', () => {
    spend.set({ scope: 'run', rootRunId: ROOT }, { billedMicro: 1 * USD });
    const verdict = budgets.evaluate(call(PRICED));
    expect(verdict.kind).toBe('ok');
    if (verdict.kind !== 'ok') return;
    expect(verdict.clamped).toBe(true);
    expect(verdict.maxOutputTokens).toBeLessThan(64_000);
    expect(verdict.maxOutputTokens).toBeGreaterThanOrEqual(CLAMP_FLOOR_TOKENS);
    // What it lowered to fits in the remaining $4.
    expect(1_000 * 3 + verdict.maxOutputTokens * 75).toBeLessThanOrEqual(4 * USD);
  });

  it('L09 AC 44 / AC 30 / L06 AC 36: with $4.95 spent the call does not fit at the floor and asks', () => {
    spend.set({ scope: 'run', rootRunId: ROOT }, { billedMicro: 4.95 * USD });
    expect(budgets.evaluate(call(PRICED))).toEqual({ kind: 'approval', budgetId: RUN_BUDGET });
  });

  it('L09 AC 30: answering extend adds the run limit again and the call fits', () => {
    seedRun(t.db, ROOT);
    spend.set({ scope: 'run', rootRunId: ROOT }, { billedMicro: 4.95 * USD });
    t.db.write((tx) => budgets.extendRun({ rootRunId: ROOT, agentId: AGENT }, tx));
    expect(budgets.evaluate(call(PRICED))).toEqual({
      kind: 'ok',
      maxOutputTokens: 64_000,
      clamped: false,
    });
  });

  it('L09 AC 30 / L06 AC 36: an agent-day crossing holds without an approval; raising the limit clears it', async () => {
    spend.set({ scope: 'agent-day', agentId: AGENT, day: today() }, { billedMicro: 24.9 * USD });
    expect(budgets.evaluate(call(PRICED))).toEqual({
      kind: 'hold',
      budgetId: DAY_BUDGET,
      scope: 'agent-day',
    });
    const changes: string[] = [];
    budgets.onChanged((c) => changes.push(c.scope));
    await budgets.set(
      { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 100 * USD },
      'local-desktop',
    );
    expect(changes).toEqual(['agent-day']);
    expect(budgets.evaluate(call(PRICED)).kind).toBe('ok');
  });

  it('L11 AC 22: a standalone embedding batch checks the month without borrowing an agent or run', async () => {
    await budgets.set({ scope: 'workspace-month', limitMicroUsd: 60 * USD }, 'local-desktop');
    const month = { scope: 'workspace-month' as const, month: today().slice(0, 7) };
    spend.set(month, { billedMicro: 59 * USD });
    spend.set({ scope: 'agent-day', agentId: AGENT, day: today() }, { billedMicro: 25 * USD });
    const batch = { modelId: PRICED, projectedMicro: USD };
    expect(budgets.overLimit(batch)).toBe(false);
    expect(budgets.overLimit({ ...batch, agentId: AGENT })).toBe(true);
    expect(budgets.overLimit({ ...batch, projectedMicro: USD + 1 })).toBe(true);
    spend.set(month, { billedMicro: 60 * USD });
    expect(budgets.overLimit({ ...batch, projectedMicro: null })).toBe(true);
    cost.local.add('local:llama');
    expect(budgets.overLimit({ ...batch, modelId: 'local:llama' })).toBe(false);
  });

  it('row 29 compares spend directly, including at the exact limit, and uses current periods', async () => {
    const priced = call(PRICED, 0, 0);
    spend.set({ scope: 'agent-day', agentId: AGENT, day: today() }, { billedMicro: 25 * USD });
    expect(budgets.overLimit(priced)).toBe(true);
    cost.local.add('local:llama');
    expect(budgets.overLimit(call('local:llama'))).toBe(false);
    t.clock.advance(DAY);
    expect(budgets.overLimit(priced)).toBe(false);
    await budgets.set({ scope: 'workspace-month', limitMicroUsd: 60 * USD }, 'local-desktop');
    spend.set({ scope: 'workspace-month', month: today().slice(0, 7) }, { billedMicro: 61 * USD });
    expect(budgets.overLimit(priced)).toBe(true);
    t.clock.advance(32 * DAY);
    expect(budgets.overLimit(priced)).toBe(false);
  });

  it('agent budget changes affect only the effective row, including removal of an override', async () => {
    const changes: boolean[] = [];
    budgets.onChanged((c) => changes.push(c.affectsHold(AGENT, ROOT)));
    const override = await budgets.set(
      { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 2 * USD },
      'local-desktop',
    );
    await budgets.set({ scope: 'agent-day', limitMicroUsd: 30 * USD }, 'local-desktop');
    await budgets.remove(override.value.id, 'local-desktop');
    await budgets.set({ scope: 'agent-day', limitMicroUsd: 40 * USD }, 'local-desktop');
    expect(changes).toEqual([true, false, true, true]);
  });

  it('L06 AC 36: a timer started just before midnight rolls at the first millisecond of the day', () => {
    const midnight = Date.UTC(2026, 6, 2);
    t.clock.set(midnight - 1);
    budgets.start();
    t.clock.advance(1);
    expect(events('budget.changed')).toHaveLength(1);
  });

  it('a month rollover invalidates usage once across the day and month budgets', async () => {
    await budgets.set({ scope: 'workspace-month', limitMicroUsd: 60 * USD }, 'local-desktop');
    const cursor = t.feed.head();
    t.clock.set(Date.UTC(2026, 0, 31, 12));
    budgets.start();
    t.clock.advance(DAY);
    const page = t.feed.read(cursor);
    expect(
      page.type === 'items' && page.items.filter((r) => r.topic === 'guardrails'),
    ).toHaveLength(2);
    expect(page.type === 'items' && page.items.filter((r) => r.topic === 'usage')).toHaveLength(1);
  });

  it('L06 AC 36: the rollover into the next day notifies the agent-day listeners', () => {
    const changes: string[] = [];
    budgets.onChanged((c) => changes.push(c.budgetId));
    budgets.start();
    t.clock.advance(DAY);
    expect(changes).toEqual([DAY_BUDGET]);
    expect(events('budget.changed')).toHaveLength(1);
  });

  it('L09 AC 31: an unpriced model and a non-local model priced 0 are stopped by the 2,000,000-token cap', () => {
    cost.unpriced('prv_1:free');
    cost.price('prv_1:zero', 0, 0);
    spend.set({ scope: 'run', rootRunId: ROOT }, { tokens: 1_999_000 });
    expect(budgets.evaluate(call('prv_1:free'))).toEqual({
      kind: 'approval',
      budgetId: RUN_BUDGET,
    });
    expect(budgets.evaluate(call('prv_1:zero'))).toEqual({
      kind: 'approval',
      budgetId: RUN_BUDGET,
    });
    // A local model is bounded by steps and wall time only.
    cost.local.add('local:llama');
    expect(budgets.evaluate(call('local:llama')).kind).toBe('ok');
  });

  it('adv-m3 guardrails #25: past the token cap a priced call asks too', () => {
    spend.set({ scope: 'run', rootRunId: ROOT }, { tokens: 2_000_000 });
    expect(budgets.evaluate(call(PRICED))).toEqual({ kind: 'approval', budgetId: RUN_BUDGET });
  });
});

describe('budget_state', () => {
  it('L09 AC 31: warned and exceeded are emitted once per period and not again after a restart', () => {
    const usage = { runId: ROOT, rootRunId: ROOT, agentId: AGENT };
    spend.set({ scope: 'run', rootRunId: ROOT }, { tokens: 1_700_000 });
    budgets.onUsageRecorded(usage);
    budgets.onUsageRecorded(usage);
    expect(events('budget.warned')).toHaveLength(1);
    spend.set({ scope: 'run', rootRunId: ROOT }, { tokens: 2_000_000 });
    budgets.onUsageRecorded(usage);
    budgets.onUsageRecorded(usage);
    expect(events('budget.exceeded')).toHaveLength(1);
    expect(events('budget.warned')).toHaveLength(1);
    budgets = build();
    budgets.onUsageRecorded(usage);
    expect(events('budget.exceeded')).toHaveLength(1);
  });
});

describe('commands', () => {
  it('rejects a limit outside the scope range', async () => {
    await expect(
      code(budgets.set({ scope: 'run', limitMicroUsd: 1 }, 'local-desktop')),
    ).resolves.toBe('budget.out_of_range');
  });

  it('signs every write through the covered ticket', async () => {
    const out = await budgets.set(
      { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 10 * USD },
      'local-desktop',
    );
    const mac = t.db.conn.prepare('select mac from budgets where id = ?').pluck().get(out.value.id);
    expect(mac).toBe(`mac:budgets:${out.value.id}`);
  });

  it('while locked a narrowing goes to the overlay and a widening fails vault.locked', async () => {
    const own = await budgets.set(
      { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 10 * USD },
      'local-desktop',
    );
    vault.state.unlocked = false;
    await budgets.set(
      { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 5 * USD },
      'local-desktop',
    );
    const row = budgets.list({ agentId: AGENT }).find((b) => b.id === own.value.id);
    expect(row?.limitMicroUsd).toBe(5 * USD);
    const overlay = t.db.conn
      .prepare("select count(*) from guardrail_narrowings where tbl = 'budgets'")
      .pluck()
      .get();
    expect(overlay).toBe(1);
    await expect(
      code(
        budgets.set(
          { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 50 * USD },
          'local-desktop',
        ),
      ),
    ).resolves.toBe('vault.locked');
    await expect(code(budgets.remove(own.value.id, 'local-desktop'))).resolves.toBe('vault.locked');
  });

  it('a seeded row cannot be removed', async () => {
    await expect(code(budgets.remove(RUN_BUDGET, 'local-desktop'))).resolves.toBe('budget.seeded');
  });
});

describe('copyAgentDay', () => {
  it('L09 AC 43: copies the own agent-day row with a fresh id and a MAC, nothing without one, and rolls back', async () => {
    const other = tid('agt', 2);
    const third = tid('agt', 3);
    t.db.write((tx) => {
      const insert = tx.conn.prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
         values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', ?, 0, 0)`,
      );
      insert.run(other, 'Bo', 'bo', 2);
      insert.run(third, 'Cy', 'cy', 3);
    });
    // No own row: nothing is copied.
    const noOverride = await budgets.copyAgentDay(AGENT);
    expect(t.db.write((tx) => noOverride(other, tx))).toBeNull();
    const own = await budgets.set(
      { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 10 * USD },
      'local-desktop',
    );
    // An override appeared after the previous preparation. Never drop it silently.
    expect(() => t.db.write((tx) => noOverride(other, tx))).toThrow(
      expect.objectContaining({ code: 'db.conflict' }),
    );
    const copy = await budgets.copyAgentDay(AGENT);
    const copied = t.db.write((tx) => copy(other, tx));
    expect(covered.prepared.at(-1)).toEqual([{ table: 'budgets', key: copied, op: 'insert' }]);
    expect(copied).not.toBeNull();
    expect(copied).not.toBe(own.value.id);
    const row = t.db.conn
      .prepare('select agent_id, limit_micro_usd, mac from budgets where id = ?')
      .get(copied) as {
      agent_id: string;
      limit_micro_usd: number;
      mac: string;
    };
    expect(row).toEqual({
      agent_id: other,
      limit_micro_usd: 10 * USD,
      mac: `mac:budgets:${String(copied)}`,
    });
    // Rolled back with the caller's transaction.
    const failedCopy = await budgets.copyAgentDay(AGENT);
    const before = t.db.conn.prepare('select count(*) from budgets').pluck().get();
    expect(() =>
      t.db.write((tx) => {
        failedCopy(third, tx);
        throw new Error('caller failed');
      }),
    ).toThrow('caller failed');
    expect(t.db.conn.prepare('select count(*) from budgets').pluck().get()).toBe(before);
  });
});

it('L10 AC 6 reserves a single ticket for the copied budget and account grants', async () => {
  await budgets.set(
    { scope: 'agent-day', agentId: AGENT, limitMicroUsd: 10 * USD },
    'local-desktop',
  );
  const key = JSON.stringify(['linear', tid('agt', 2)]);
  const grant = { table: 'integration_grants', key, op: 'insert' as const };
  const copy = await budgets.copyAgentDay(AGENT, {
    changes: [grant],
    apply() {
      throw new Error('simulated grant conflict');
    },
  });
  expect(covered.prepared.at(-1)).toContainEqual(grant);
  expect(() => t.db.write((tx) => copy(tid('agt', 2), tx))).toThrow('simulated grant conflict');
});

describe('the caps of a run that goes to a host (§5.13 "Host runs")', () => {
  const left = () => budgets.remaining({ rootRunId: ROOT, agentId: AGENT });
  const set = (scope: 'run' | 'agent-day' | 'workspace-month', limit: number, enabled = true) =>
    budgets.set(
      {
        ...{ scope, limitMicroUsd: limit * USD, basis: 'billable', enabled },
        ...(scope === 'workspace-month' ? {} : { agentId: AGENT }),
      },
      'local-desktop',
    );

  it('sends what is left of the run and the smallest of its periods', async () => {
    await set('run', 5);
    await set('agent-day', 10);
    await set('workspace-month', 100);
    spend.set({ scope: 'run', rootRunId: ROOT }, { billedMicro: 2 * USD, tokens: 500_000 });
    spend.set({ scope: 'agent-day', agentId: AGENT, day: today() }, { billedMicro: 4 * USD });
    expect(left()).toEqual({
      runMicroUsd: 3 * USD,
      runTokens: 1_500_000,
      periodMicroUsd: 6 * USD,
      // The host counts everything that this run ever cost.
      periodTreeMicroUsd: 8 * USD,
      basis: 'billable',
    });
    spend.set({ scope: 'workspace-month', month: today().slice(0, 7) }, { billedMicro: 101 * USD });
    expect(left().periodMicroUsd).toBe(0);
  });

  it('R4900: has no cap for a budget that is off', async () => {
    await set('run', 5, false);
    await set('agent-day', 10, false);
    expect(left()).toMatchObject({ runMicroUsd: null, runTokens: null, periodMicroUsd: null });
  });
});
