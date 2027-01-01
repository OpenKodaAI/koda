import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, openTestCore } from '../../api/testing';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createDomainBus } from '../../kernel';
import { createBudgets } from '../budgets/service';
import { fakeCost, fakeSpend } from '../budgets/testing';
import { createKillSwitch } from '../kill-switch/service';
import {
  fakeApprovalCanceller,
  fakeCovered,
  fakeInFlight,
  fakePauser,
  fakeSandboxStates,
} from '../kill-switch/testing';
import { createLimits } from '../limits/service';
import { createApprovals } from './service';
import {
  AGENT,
  DEVICE,
  fakeBudgetExtension,
  fakeCalls,
  fakeKill,
  fakeLog,
  fakeRules,
  fakeRuns,
  fakeVault,
  seedBase,
  seedRun,
  tid,
} from './testing';

/**
 * Package A's procedures through the real router and interceptor (`routes/approvals.ts`), with
 * the services on their own temp database injected as the `safety` facade.
 */

const RUN1 = tid('run', 1);
const STP1 = tid('stp', 1);
const KEY = '01JM0CK00000000000000000C1';
const PATHS = [
  'guardrails.state',
  'guardrails.budgets',
  'guardrails.setBudget',
  'guardrails.removeBudget',
  'guardrails.setLimits',
  'guardrails.engageKillSwitch',
  'guardrails.releaseKillSwitch',
  'approvals.list',
  'approvals.get',
  'approvals.answer',
  'approvals.retry',
  'approvals.continueWithout',
];

let t: MigratedTestDb;
let core: ReturnType<typeof openTestCore>;
let client: KodaClient;
let raise: () => string;
let pauses: ReturnType<typeof fakePauser>;

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  seedRun(t.db, RUN1, [STP1]);
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const vault = fakeVault(true);
  const covered = fakeCovered(() => vault.state.unlocked);
  const runs = fakeRuns();
  runs.add(RUN1);
  const calls = fakeCalls();
  calls.setInfo(STP1);
  const limits = createLimits({
    db: t.db,
    feed: t.feed,
    clock: t.clock,
    bus: createDomainBus(),
    covered,
    vault,
    events,
    agentOf: () => AGENT,
  });
  const approvals = createApprovals({
    db: t.db,
    feed: t.feed,
    events,
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    runs,
    calls,
    rules: fakeRules(),
    log: fakeLog(),
    vault,
    kill: fakeKill(),
    budgets: fakeBudgetExtension(),
    limits: limits.get,
  });
  const budgets = createBudgets({
    db: t.db,
    feed: t.feed,
    events,
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    covered,
    vault,
    cost: fakeCost(),
    spend: fakeSpend(),
    zone: { zone: () => 'UTC' },
  });
  pauses = fakePauser();
  const killSwitch = createKillSwitch({
    db: t.db,
    feed: t.feed,
    events,
    clock: t.clock,
    logger: t.logger,
    covered,
    vault,
    runs: pauses,
    approvals: fakeApprovalCanceller(),
    inFlight: fakeInFlight(),
    sandbox: fakeSandboxStates(),
    integrity: undefined,
    limits: limits.get,
  });
  raise = () =>
    t.db.write((tx) =>
      approvals.raise(
        {
          kind: 'tool',
          runId: RUN1,
          stepId: STP1,
          details: { rows: [], external: false, global: false },
          options: ['allow-once', 'deny'],
          reasonCodes: ['mode_ask'],
        },
        tx,
      ),
    ).approvalId;
  core = openTestCore({}, undefined, {
    facades: { safety: { approvals, budgets, limits, killSwitch } },
  });
  client = createInProcessClient(core.core);
});
afterEach(() => {
  core.close();
  t.close();
});

async function failure(call: () => Promise<unknown>) {
  try {
    await call();
  } catch (error) {
    return toKodaError(error).code;
  }
  return 'ok';
}

describe('package A over RPC', () => {
  it('advertises the procedures it serves', async () => {
    const hello = await client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    });
    for (const path of PATHS) expect(hello.capabilities).toContain(`${path}@0.4`);
  });

  it('L09 AC 15: lists, reads and answers an approval; a second answer is already_resolved', async () => {
    const id = raise();
    const page = await client.approvals.list({});
    expect(page.items.map((i) => i.id)).toEqual([id]);
    expect((await client.approvals.get({ approvalId: id })).state).toBe('pending');
    const results = await Promise.allSettled([
      client.approvals.answer({ approvalId: id, answer: 'allow-once', idempotencyKey: KEY }),
      client.approvals.answer({ approvalId: id, answer: 'deny' }),
    ]);
    const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.value] : []));
    const lost = results.flatMap((r) =>
      r.status === 'rejected' ? [toKodaError(r.reason).code] : [],
    );
    expect(won).toHaveLength(1);
    expect(won[0]).toMatchObject({ state: 'answered', ruleCreated: false });
    expect(lost).toEqual(['approval.already_resolved']);
  });

  it('retry and continueWithout of a pending approval fail approval.not_expired', async () => {
    const id = raise();
    expect(await failure(() => client.approvals.retry({ approvalId: id }))).toBe(
      'approval.not_expired',
    );
    expect(await failure(() => client.approvals.continueWithout({ approvalId: id }))).toBe(
      'approval.not_expired',
    );
  });

  it('serves budgets and limits', async () => {
    const budgets = await client.guardrails.budgets({ agentId: AGENT });
    expect(budgets).toHaveLength(2);
    const set = await client.guardrails.setBudget({
      scope: 'agent-day',
      agentId: AGENT,
      limitMicroUsd: 10_000_000,
    });
    expect(set.value).toMatchObject({ agentId: AGENT, limitMicroUsd: 10_000_000, seeded: false });
    const removed = await client.guardrails.removeBudget({ budgetId: set.value.id });
    expect(removed.value).toEqual({ ok: true });
    const limits = await client.guardrails.setLimits({ identicalCalls: 4 });
    expect(limits.value.identicalCalls).toBe(4);
    expect(await failure(() => client.guardrails.setLimits({ identicalCalls: 99 }))).not.toBe('ok');
  });

  it('L09 AC 32: engages from any principal; releasing from a device fails; the state follows', async () => {
    const device = createInProcessClient(core.core, DEVICE);
    const engaged = await client.guardrails.engageKillSwitch({});
    expect(engaged.value.killSwitch.engaged).toBe(true);
    expect(pauses.state.calls).toBe(1);
    expect((await client.guardrails.state({})).killSwitch.engaged).toBe(true);
    expect(await failure(() => device.guardrails.releaseKillSwitch({ confirm: true }))).not.toBe(
      'ok',
    );
    const released = await client.guardrails.releaseKillSwitch({ confirm: true });
    expect(released.value.killSwitch.engaged).toBe(false);
  });
});
