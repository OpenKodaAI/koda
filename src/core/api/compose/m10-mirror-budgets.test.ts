import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createInProcessClient } from '../testing';
import { mirrorPair, said } from './m10-mirror-fixture';

/** The money of a run on a host (L24b §5.17, L09 §5.13 "Host runs"). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const USD = 1_000_000;
/** With $100 for a million tokens of an answer and nothing for a question. */
const DOLLAR = 10_000;
const works = (dollars: number) => ({
  stream: [{ toolCall: { name: 'list_dir', args: { path: '.' } } }],
  finish: 'tool-calls',
  usage: { input: 0, output: dollars * DOLLAR },
});
const mayWrite = (h: Pair, dollars: number) =>
  h.t.db.prepare('update agents set max_output_tokens = ?').run(Math.round(dollars * DOLLAR));
const budgetsOf = (h: Pair) => ({
  set: (scope: 'run' | 'agent-day', dollars: number) =>
    h.t.client.guardrails.setBudget({
      ...{ scope, limitMicroUsd: dollars * USD, basis: 'billable', agentId: h.agentId },
    }),
  /** What a call of this agent on the desktop meets, when it may cost this much. */
  async local(dollars: number, costs = 0) {
    mayWrite(h, dollars);
    const { value: conversation } = await h.t.client.conversations.create({
      ...{ kind: 'session', title: 'Here', agentIds: [h.agentId] },
    });
    await createInProcessClient(h.t.core).test.fakeModel.load({
      connectionId: h.connectionId,
      script: { turns: [said('Here', { usage: { input: 1, output: costs * DOLLAR } })] },
    });
    const { runId } = await h.send(conversation.id, 'Go');
    let status = '';
    await h
      .until(() => (status = h.run(runId)?.status ?? ''))
      .toMatch(/^(completed|held|waiting_approval|failed)$/);
    const { hold_reason } = h.run(runId)!;
    if (status === 'held') await h.t.client.runs.stop({ runId });
    return hold_reason ?? status;
  },
  caps: (runId: string) =>
    h.t.db
      .prepare(
        'select run_cap_micro_usd as run, period_cap_micro_usd as period from host_runs where run_id = ?',
      )
      .get(runId),
  mirrored: () =>
    h.t.db.prepare('select coalesce(sum(cost_micro), 0) from usage_events').pluck().get(),
});
const status = (h: Pair, runId: string) =>
  h.host.prepare('select status, hold_reason from runs where id = ?').get(runId);
const cards = (db: Pair['t']['db']) =>
  db.prepare("select id from approvals where kind = 'budget'").all();

describe.skipIf(process.platform === 'win32')('budgets of host runs', { timeout: 60_000 }, () => {
  it('L24b AC 107: a run that waits for a budget hears of the new one when the link is back', async () => {
    const h = await pair();
    const budgets = budgetsOf(h);
    h.price(0, 100 * USD);
    mayWrite(h, 0.1);
    await budgets.set('agent-day', 2);
    await h.load([works(1.99), said('Done', { usage: { input: 0, output: 100 } })]);
    const { runId } = await h.send(await h.talk(), 'Go');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    await h.away();
    await budgets.set('agent-day', 5);
    await h.back();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    const calls = h.linkCalls().slice(h.linkCalls().lastIndexOf('hostlink.hello'));
    expect(calls.indexOf('hostlink.runs.budget')).toBeGreaterThan(
      calls.indexOf('hostlink.runs.list'),
    );
  });

  it('L24b AC 30: a run at the cap of its period waits without a card until the budget is raised', async () => {
    const h = await pair();
    const budgets = budgetsOf(h);
    h.price(0, 100 * USD);
    mayWrite(h, 0.1);
    await budgets.set('run', 5);
    await budgets.set('agent-day', 2);
    await h.load([works(1.99), said('Done', { usage: { input: 0, output: 100 } })]);
    const { runId } = await h.send(await h.talk(), 'Go');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    expect(status(h, runId)).toEqual({ status: 'held', hold_reason: 'budget' });
    expect(budgets.caps(runId)).toEqual({ run: 5 * USD, period: 2 * USD });
    expect([...cards(h.host), ...cards(h.t.db)]).toEqual([]);
    expect(h.linkCalls()).not.toContain('hostlink.runs.budget');

    // The budget of one run is another matter.
    await budgets.set('run', 9);
    await h.until(() => status(h, runId)).toMatchObject({ status: 'held' });
    await budgets.set('agent-day', 4);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(budgets.caps(runId)).toMatchObject({ period: 4 * USD });
  });

  it('L24b AC 30: the desktop counts what a host may still spend, at every step', async () => {
    const h = await pair();
    const budgets = budgetsOf(h);
    h.price(0, 100 * USD);
    mayWrite(h, 0.1);
    await budgets.set('run', 3);
    await budgets.set('agent-day', 5);
    await h.load([
      works(1),
      said('Done', { delayMs: 3_600_000, usage: { input: 0, output: 100 } }),
    ]);
    expect(await budgets.local(5)).toBe('completed');
    await h.away();
    const { runId } = await h.send(await h.talk(), 'Go');
    // Nothing is promised before the bundle is made.
    expect(await budgets.local(5)).toBe('completed');
    mayWrite(h, 0.1);
    await h.back();
    await h.until(() => budgets.caps(runId)).toEqual({ run: 3 * USD, period: 5 * USD });
    expect(await budgets.local(2)).toBe('completed');
    expect(await budgets.local(2.01)).toBe('budget');
    await h.until(() => budgets.mirrored()).toBe(1 * USD);
    // A dollar moved from what was promised to what was spent.
    expect(await budgets.local(2)).toBe('completed');
    expect(await budgets.local(2.01)).toBe('budget');
  });

  it('a budget that changes while the link is being set up is not lost', async () => {
    const h = await pair();
    const budgets = budgetsOf(h);
    await budgets.set('run', 3);
    await budgets.set('agent-day', 4);
    await h.load([said('Slow', { delayMs: 3_600_000 })]);
    const { runId = '' } = await h.send(await h.talk(), 'Go');
    await h.until(() => status(h, runId)).toMatchObject({ status: 'running' });
    await h.away();
    h.p.cores().step({
      ...{ number: 9, name: 'a person changes the budget' },
      run: async () => void (await budgets.set('agent-day', 2)),
    });
    await h.back();
    await h.until(() => budgets.caps(runId)).toEqual({ run: 3 * USD, period: 2 * USD });
  });

  it('L09 AC 41: a local call counts what a host may spend, and the host follows the budget of the day', async () => {
    const h = await pair();
    const budgets = budgetsOf(h);
    h.price(0, 100 * USD);
    await budgets.set('run', 3);
    await budgets.set('agent-day', 5);
    mayWrite(h, 1);
    expect(await budgets.local(1, 1)).toBe('completed');
    expect(budgets.mirrored()).toBe(1 * USD);

    const LONG = 600_000;
    mayWrite(h, 0.1);
    await h.load([
      { ...works(0.5), delayMs: LONG },
      { ...works(0.5), delayMs: LONG },
      said('Done', { usage: { input: 0, output: 100 } }),
    ]);
    const { runId = '' } = await h.send(await h.talk(), 'Go');
    await h.until(() => budgets.caps(runId)).toEqual({ run: 3 * USD, period: 4 * USD });
    await h.until(() => status(h, runId)).toMatchObject({ status: 'running' });
    // Of five, one is spent and three belong to the host.
    expect(await budgets.local(1.01)).toBe('budget');
    expect(await budgets.local(1)).toBe('completed');
    await h.asked(1);
    await h.later(LONG);
    await h.until(() => budgets.mirrored()).toBe(1.5 * USD);
    expect(await budgets.local(1.01)).toBe('budget');
    expect(await budgets.local(1)).toBe('completed');

    await budgets.set('agent-day', 2);
    await h.until(() => budgets.caps(runId)).toEqual({ run: 3 * USD, period: 1 * USD });
    await h.asked(2);
    await h.later(LONG);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    expect([...cards(h.host), ...cards(h.t.db)]).toEqual([]);
    await budgets.set('agent-day', 5);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(budgets.caps(runId)).toMatchObject({ period: 4 * USD });
  });
});
