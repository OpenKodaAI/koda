import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { AGENT, fakeVault, seedBase, seedRun, tid } from '../approvals/testing';
import { fakeCovered } from '../kill-switch/testing';
import type { GivenCaps } from './given';
import { createBudgets, type BudgetsService } from './service';
import { fakeCost, fakeSpend } from './testing';

/** The amounts that a desktop gives to a run on a host (L09 §5.13 "Host runs"). */

const USD = 1_000_000;
const ROOT = tid('run', 1);
const OTHER = tid('run', 2);
const PRICED = 'prv_1:priced';
const CAPS: GivenCaps = {
  ...{ runCapMicroUsd: 3 * USD, runCapTokens: 1_000, periodCapMicroUsd: 4 * USD },
  basis: 'billable',
};

let t: MigratedTestDb;
let spend: ReturnType<typeof fakeSpend>;
let given: Map<string, GivenCaps>;
let budgets: BudgetsService;

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  seedRun(t.db, ROOT);
  seedRun(t.db, OTHER);
  spend = fakeSpend();
  given = new Map([[ROOT, CAPS]]);
  const cost = fakeCost();
  cost.price(PRICED, 0, 10);
  const vault = fakeVault(true);
  budgets = createBudgets({
    ...{ db: t.db, feed: t.feed, clock: t.clock, ids: t.ids, logger: t.logger },
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    covered: fakeCovered(() => vault.state.unlocked),
    ...{ vault, cost, spend, zone: { zone: () => 'UTC' } },
    capsOf: (id) => given.get(id),
  });
});
afterEach(() => {
  budgets.stop();
  t.close();
});

const call = (more: object = {}) =>
  budgets.evaluate({
    ...{ rootRunId: ROOT, agentId: AGENT, modelId: PRICED, inputTokens: 0 },
    ...{ maxOutputTokens: 100_000, ...more },
  });
const spent = (billedMicro: number, more: object = {}) =>
  spend.set({ scope: 'run', rootRunId: ROOT }, { billedMicro, ...more });

describe('the budget of a run that a desktop sent', () => {
  it('asks at the cap of the run, and holds at the one of the period', () => {
    spent(1 * USD);
    expect(call()).toMatchObject({ kind: 'ok', clamped: false });
    spent(3 * USD);
    expect(call()).toMatchObject({ kind: 'approval' });
    spent(4 * USD);
    expect(call()).toMatchObject({ kind: 'hold' });
  });

  it('counts the whole tree against the period, whatever the budgets of this Core say', async () => {
    given.set(ROOT, { ...CAPS, runCapMicroUsd: null, runCapTokens: null });
    await budgets.set({ scope: 'agent-day', limitMicroUsd: 10_000 }, 'local-desktop');
    spent(2.5 * USD);
    expect(call()).toMatchObject({ kind: 'ok' });
    given.set(ROOT, { ...CAPS, runCapMicroUsd: null, runCapTokens: null, periodCapMicroUsd: null });
    spent(900 * USD);
    expect(call()).toMatchObject({ kind: 'ok', clamped: false });
    expect(budgets.overLimit({ rootRunId: ROOT, agentId: AGENT, modelId: PRICED })).toBe(false);
  });

  it('counts what a plan would have cost when the desktop asks for it', () => {
    spent(1 * USD, { equivalentMicro: 1.5 * USD });
    expect(call()).toMatchObject({ kind: 'ok' });
    given.set(ROOT, { ...CAPS, basis: 'equivalent', runCapMicroUsd: 2.5 * USD });
    expect(call()).toMatchObject({ kind: 'approval' });
  });

  it('asks at the tokens of models without a price', () => {
    given.set(ROOT, { ...CAPS, runCapTokens: 200_000 });
    spent(0, { tokens: 99_000 });
    expect(call({ modelId: 'prv_1:unknown' })).toMatchObject({ kind: 'ok' });
    spent(0, { tokens: 200_000 });
    expect(call({ modelId: 'prv_1:unknown' })).toMatchObject({ kind: 'approval' });
  });

  it('R4951: extend adds the caps of the bundle once more', () => {
    spent(3 * USD, { tokens: 1_000 });
    t.db.write((tx) => budgets.extendRun({ rootRunId: ROOT, agentId: AGENT }, tx));
    expect(call()).toMatchObject({ kind: 'ok' });
    expect(
      t.db.conn.prepare('select extra_micro_usd, extra_tokens from run_budget_extensions').all(),
    ).toEqual([{ extra_micro_usd: 3 * USD, extra_tokens: 1_000 }]);
    // The period is not the business of an answer on a card.
    spent(4 * USD);
    expect(call()).toMatchObject({ kind: 'hold' });
  });

  it('lifts a hold only for the run that got more', () => {
    const heard: boolean[][] = [];
    budgets.onChanged((change) =>
      heard.push([change.affectsHold(AGENT, ROOT), change.affectsHold(AGENT, OTHER)]),
    );
    budgets.raised(ROOT);
    expect(heard).toEqual([[true, false]]);
  });

  it('L09 §5.13: calls at the same time share what the desktop gave, and one below waits (R5755)', async () => {
    given.set(ROOT, { ...CAPS, runCapTokens: null });
    const wanted = { rootRunId: ROOT, agentId: AGENT, modelId: PRICED, inputTokens: 0 };
    const lead = await budgets.admit({ ...wanted, maxOutputTokens: 280_000 }, undefined);
    const worker = { ...wanted, agentId: tid('agt', 2) };
    // $3 less $2.80.
    expect(await budgets.admit({ ...worker, maxOutputTokens: 100_000 }, undefined)).toMatchObject({
      ...{ kind: 'ok', maxOutputTokens: 20_000, clamped: true },
    });
    let third: unknown;
    void budgets
      .admit({ ...worker, maxOutputTokens: 100_000 }, undefined)
      .then((verdict) => (third = verdict));
    await new Promise(setImmediate);
    expect(third).toBeUndefined();
    if (lead.kind !== 'ok') throw new Error('not allowed');
    spent(0.1 * USD);
    lead.settle();
    await new Promise(setImmediate);
    expect(third).toMatchObject({ kind: 'ok', maxOutputTokens: 100_000, clamped: false });
  });

  it('L09 §5.13: the share of the host itself is one for all of its runs at the same time (R5755)', async () => {
    const shared: GivenCaps = {
      ...{ runCapMicroUsd: null, runCapTokens: null, periodCapMicroUsd: null, basis: 'billable' },
      periods: [
        {
          ...{ scope: 'workspace-month', limitMicroUsd: USD },
          spent: { billedMicro: 0, equivalentMicro: 0 },
        },
      ],
    };
    given.set(ROOT, shared).set(OTHER, shared);
    const wanted = { agentId: AGENT, modelId: PRICED, inputTokens: 0, maxOutputTokens: 60_000 };
    const first = await budgets.admit({ ...wanted, rootRunId: ROOT }, undefined);
    expect(first).toMatchObject({ kind: 'ok', clamped: false });
    let second: unknown;
    void budgets
      .admit({ ...wanted, rootRunId: OTHER }, undefined)
      .then((verdict) => (second = verdict));
    await new Promise(setImmediate);
    expect(second).toBeUndefined();
    if (first.kind !== 'ok') throw new Error('not allowed');
    first.settle();
    await new Promise(setImmediate);
    expect(second).toMatchObject({ kind: 'ok', clamped: false });
  });

  it('holds a run that a host started when the share of all of them is used up', () => {
    const share = (spentMicro: number, scope: 'agent-day' | 'workspace-month') =>
      given.set(ROOT, {
        ...{ runCapMicroUsd: null, runCapTokens: null, periodCapMicroUsd: null, basis: 'billable' },
        periods: [
          {
            ...{ scope, limitMicroUsd: USD },
            spent: { billedMicro: spentMicro, equivalentMicro: 0 },
          },
        ],
      });
    const run = { rootRunId: ROOT, agentId: AGENT, modelId: PRICED };
    for (const scope of ['agent-day', 'workspace-month'] as const) {
      share(0.5 * USD, scope);
      expect(call({ maxOutputTokens: 40_000 })).toMatchObject({ kind: 'ok' });
      expect(budgets.overLimit(run)).toBe(false);
      share(USD, scope);
      // The tree itself cost nothing yet.
      expect(call()).toMatchObject({ kind: 'hold' });
      expect(budgets.overLimit(run)).toBe(true);
    }
  });
});
