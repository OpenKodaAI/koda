import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { AGENT, fakeVault, seedBase, seedRun, tid } from '../approvals/testing';
import { fakeCovered } from '../kill-switch/testing';
import { localDay, localMonth } from './periods';
import { createBudgets, type BudgetsService } from './service';
import { fakeCost, fakeSpend } from './testing';

const USD = 1_000_000;
const ROOT = tid('run', 1);
const PRICED = 'prv_1:priced';
const FREE = 'prv_1:unpriced';
const LOCAL = 'prv_2:local';
let t: MigratedTestDb;
let spend: ReturnType<typeof fakeSpend>;
let budgets: BudgetsService;
/** What the runs on hosts may still cost. */
let promised: number;

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  const vault = fakeVault(true);
  spend = fakeSpend();
  promised = 0;
  const cost = fakeCost();
  // $3 for a million tokens of input and $75 of output.
  cost.price(PRICED, 3, 75);
  cost.unpriced(FREE);
  cost.local.add(LOCAL);
  budgets = createBudgets({
    ...{ db: t.db, feed: t.feed, clock: t.clock, ids: t.ids, logger: t.logger },
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    ...{ covered: fakeCovered(() => vault.state.unlocked), vault, cost, spend },
    zone: { zone: () => 'UTC' },
    committed: () => promised,
  });
});
afterEach(() => {
  budgets.stop();
  t.close();
});

const call = { rootRunId: ROOT, agentId: AGENT, modelId: PRICED, inputTokens: 1_000 };
const most = (tokens: number) => 1_000 * 3 + tokens * 75;
const spentInRun = (micro: number) =>
  spend.set({ scope: 'run', rootRunId: ROOT }, { billedMicro: micro });
const spentToday = (micro: number) =>
  spend.set(
    { scope: 'agent-day', agentId: AGENT, day: localDay(t.clock.now(), 'UTC') },
    { billedMicro: micro },
  );
/** What a call waits for has every chance to come, and it does not. */
async function settled() {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}
function watch<T>(work: Promise<T>) {
  const seen: { value?: T } = {};
  void work.then((value) => (seen.value = value));
  return seen;
}
async function allow(input: Parameters<BudgetsService['admit']>[0], options = {}) {
  const verdict = await budgets.admit(input, undefined, options);
  if (verdict.kind !== 'ok') throw new Error(`not allowed: ${verdict.kind}`);
  return verdict;
}

describe('calls at the same time (L09 §5.13, R5755)', () => {
  it('L09 §5.13: two calls of one tree that are checked before either reports fit the run budget together', async () => {
    spentInRun(1 * USD);
    const first = await allow({ ...call, maxOutputTokens: 40_000 });
    const second = await allow({ ...call, maxOutputTokens: 40_000 });
    expect(first).toMatchObject({ maxOutputTokens: 40_000, clamped: false });
    // $1 spent and $3.003 on its way leave $0.997 of $5.
    expect(second).toMatchObject({ maxOutputTokens: 13_253, clamped: true });
    expect(1 * USD + most(40_000) + most(13_253)).toBeLessThanOrEqual(5 * USD);
    // The first one was much cheaper than its estimate, and only the ledger has it now.
    first.settle();
    spentInRun(1.1 * USD);
    second.settle();
    expect(await allow({ ...call, maxOutputTokens: 40_000 })).toMatchObject({ clamped: false });
  });

  it('L09 §5.13: six runs of one agent that are checked together stay within its day, and none is held', async () => {
    spentToday(21 * USD);
    const runs = Array.from({ length: 6 }, (_, index) =>
      watch(
        budgets.admit(
          { ...call, rootRunId: tid('run', index + 2), maxOutputTokens: 48_000 },
          undefined,
        ),
      ),
    );
    await settled();
    expect(runs.map(({ value }) => value?.kind)).toEqual(['ok', ...Array<undefined>(5)]);
    // $3.60 of $3.603 was not needed, so the next one goes, in the order in which they came.
    for (const [index, run] of runs.entries()) {
      if (run.value?.kind !== 'ok') throw new Error(`run ${index} waits`);
      run.value.settle();
      spentToday((21 + (index + 1) / 100) * USD);
      await settled();
    }
    expect(runs.every(({ value }) => value?.kind === 'ok')).toBe(true);
  });

  it('L09 §5.13: a wait ends with the ledger that decides, so a used budget still asks or holds', async () => {
    spentInRun(1 * USD);
    const first = await allow({ ...call, maxOutputTokens: 52_000 });
    const second = watch(budgets.admit({ ...call, maxOutputTokens: 16_000 }, undefined));
    await settled();
    expect(second.value).toBeUndefined();
    first.settle();
    spentInRun(4.9 * USD);
    await settled();
    expect(second.value).toMatchObject({ kind: 'approval' });

    spentInRun(0);
    spentToday(24 * USD);
    const day = await allow({ ...call, maxOutputTokens: 13_000 });
    const held = watch(budgets.admit({ ...call, maxOutputTokens: 13_000 }, undefined));
    await settled();
    expect(held.value).toBeUndefined();
    day.settle();
    spentToday(25 * USD);
    await settled();
    expect(held.value).toMatchObject({ kind: 'hold', scope: 'agent-day' });
  });

  it('L09 §5.13: the caller ends a wait, and it leaves nothing behind', async () => {
    const first = await allow({ ...call, maxOutputTokens: 64_000 });
    const stop = new AbortController();
    const second = watch(budgets.admit({ ...call, maxOutputTokens: 16_000 }, stop.signal));
    await settled();
    expect(second.value).toBeUndefined();
    stop.abort();
    await settled();
    expect(second.value).toEqual({ kind: 'cut' });
    first.settle();
    expect(await allow({ ...call, maxOutputTokens: 64_000 })).toMatchObject({ clamped: false });
  });

  it('L09 §5.13: more money ends a wait at once', async () => {
    seedRun(t.db, ROOT);
    const first = await allow({ ...call, maxOutputTokens: 64_000 });
    const second = watch(budgets.admit({ ...call, maxOutputTokens: 16_000 }, undefined));
    await settled();
    expect(second.value).toBeUndefined();
    t.db.write((tx) => budgets.extendRun({ rootRunId: ROOT, agentId: AGENT }, tx));
    await settled();
    expect(second.value).toMatchObject({ kind: 'ok', clamped: false });
    first.settle();
  });

  it('L09 §5.13: what a person sees and what stops a CLI stays the ledger', async () => {
    spentToday(20 * USD);
    const before = budgets.list({ agentId: AGENT });
    await allow({ ...call, maxOutputTokens: 60_000 });
    expect(budgets.list({ agentId: AGENT })).toEqual(before);
    expect(budgets.periodLeft('agent-day', AGENT)).toMatchObject({ left: 5 * USD });
    expect(budgets.overLimit({ agentId: AGENT, modelId: PRICED })).toBe(false);
    const cli = { ...call, externalRuntime: true as const, inputTokens: 0, maxOutputTokens: 0 };
    expect(budgets.evaluate(cli).kind).toBe('ok');
    const states = t.db.conn.prepare('select count(*) from budget_state').pluck();
    expect(states.get()).toBe(0);
  });

  it('L09 §5.13: a call that needs its whole answer waits where another is made shorter', async () => {
    const first = await allow({ ...call, maxOutputTokens: 60_000 });
    const title = watch(
      budgets.admit({ ...call, maxOutputTokens: 8_000 }, undefined, { whole: true }),
    );
    await settled();
    expect(title.value).toBeUndefined();
    expect(await allow({ ...call, maxOutputTokens: 8_000 })).toMatchObject({ clamped: true });
    first.settle();
    await settled();
    expect(title.value).toMatchObject({ kind: 'ok', clamped: false });
  });

  it('L09 §5.13: a call that the person allowed goes once, also when more is needed', async () => {
    spentInRun(5 * USD);
    const wanted = { ...call, maxOutputTokens: 16_000 };
    expect(await budgets.admit(wanted, undefined)).toMatchObject({ kind: 'approval' });
    expect(await allow(wanted, { granted: true })).toMatchObject({ maxOutputTokens: 16_000 });
  });

  it('L09 §5.13: tokens of a model without a price count in the same way, and a local model never waits', async () => {
    const wanted = { ...call, modelId: FREE, maxOutputTokens: 1_500_000 };
    const first = await allow(wanted);
    expect(await allow(wanted)).toMatchObject({ clamped: true, maxOutputTokens: 498_000 });
    const next = watch(budgets.admit(wanted, undefined));
    await settled();
    expect(next.value).toBeUndefined();
    await allow({ ...wanted, modelId: LOCAL });
    first.settle();
    await settled();
    expect(next.value).toMatchObject({ kind: 'ok' });
  });

  it('L09 §5.13: other agents, other trees and other months are not in the way of a call', async () => {
    await allow({ ...call, maxOutputTokens: 64_000 });
    const other = { ...call, rootRunId: tid('run', 2), agentId: tid('agt', 2) };
    expect(await allow({ ...other, maxOutputTokens: 64_000 })).toMatchObject({ clamped: false });
  });

  it('L09 §5.13: what is promised to a host and what is on its way here each count once', async () => {
    spentToday(20 * USD);
    promised = 2 * USD;
    const other = (n: number, maxOutputTokens: number) =>
      budgets.admit({ ...call, rootRunId: tid('run', n), maxOutputTokens }, undefined);
    const first = await other(2, 30_000);
    if (first.kind !== 'ok') throw new Error('not allowed');
    // $25 for the day, less $20, $2 and $2.253, holds one of $0.603 and not one of $0.903.
    expect(await other(3, 8_000)).toMatchObject({ kind: 'ok' });
    const third = watch(other(4, 12_000));
    await settled();
    expect(third.value).toBeUndefined();
    // The first one cost $0.10. More was promised meanwhile, so the ledger alone says no.
    spentToday(20.1 * USD);
    promised = 4.5 * USD;
    first.settle();
    await settled();
    expect(third.value).toMatchObject({ kind: 'hold', scope: 'agent-day' });
  });

  it('L09 §5.13: media outside of a step count in the day and the month, part after part', async () => {
    await budgets.set(
      { scope: 'workspace-month', limitMicroUsd: 2 * USD, basis: 'billable', enabled: true },
      'local-desktop',
    );
    const month = { scope: 'workspace-month' as const, month: localMonth(t.clock.now(), 'UTC') };
    const embed = { modelId: PRICED, projectedMicro: 1.5 * USD };
    const first = await budgets.admitPaid(embed, undefined);
    const second = watch(budgets.admitPaid({ ...embed, agentId: AGENT }, undefined));
    await settled();
    expect(second.value).toBeUndefined();
    if (first.kind !== 'ok') throw new Error('not allowed');
    // Two of three batches are in the ledger.
    first.settle(1 / 3);
    spend.set(month, { billedMicro: 0.01 * USD });
    await settled();
    expect(second.value).toBeUndefined();
    first.settle();
    await settled();
    expect(second.value).toMatchObject({ kind: 'ok' });
    spend.set(month, { billedMicro: 1.9 * USD });
    expect(await budgets.admitPaid(embed, undefined)).toEqual({ kind: 'over' });
  });
});
