import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalKind } from '@koda/contracts/entities/approval';
import { createEventStore, type WriteTx } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { isKodaError } from '../../kernel';
import { MAX_PENDING_PER_RUN } from './raise';
import type { ApprovalRequest } from './ports';
import { createApprovals, type ApprovalsService } from './service';
import {
  DEVICE,
  SESSION,
  TEST_LIMITS,
  tid,
  fakeBudgetExtension,
  fakeCalls,
  fakeKill,
  fakeLog,
  fakeRules,
  fakeRuns,
  fakeVault,
  seedBase,
  seedRun,
} from './testing';

const MIN = 60_000;
const RUN1 = tid('run', 1);
const RUN2 = tid('run', 2);
const STP1 = tid('stp', 1);
const STP2 = tid('stp', 2);

let t: MigratedTestDb;
let runs: ReturnType<typeof fakeRuns>;
let calls: ReturnType<typeof fakeCalls>;
let rules: ReturnType<typeof fakeRules>;
let log: ReturnType<typeof fakeLog>;
let vault: ReturnType<typeof fakeVault>;
let kill: ReturnType<typeof fakeKill>;
let budgets: ReturnType<typeof fakeBudgetExtension>;
let approvals: ApprovalsService;

function build(
  onResolved?: (tx: WriteTx, id: string) => 'memory.pin_limit' | void,
): ApprovalsService {
  return createApprovals({
    db: t.db,
    ...(onResolved ? { onResolved } : {}),
    feed: t.feed,
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    runs,
    calls,
    rules,
    log,
    vault,
    kill,
    budgets,
    limits: () => TEST_LIMITS,
  });
}

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  runs = fakeRuns();
  calls = fakeCalls();
  rules = fakeRules();
  log = fakeLog();
  vault = fakeVault(true);
  kill = fakeKill();
  budgets = fakeBudgetExtension();
  approvals = build();
});
afterEach(() => {
  approvals.stop();
  t.close();
});

function addRun(runId: string, steps: string[], fields: Parameters<typeof runs.add>[1] = {}) {
  seedRun(t.db, runId, steps);
  runs.add(runId, fields);
  for (const s of steps) calls.setInfo(s);
}

function raise(
  kind: ApprovalKind,
  runId: string,
  stepId: string | null,
  extra: Partial<ApprovalRequest> = {},
) {
  return t.db.write((tx) =>
    approvals.raise(
      {
        kind,
        runId,
        stepId,
        details: { rows: [], external: false, global: false },
        options: [],
        reasonCodes: ['mode_ask'],
        toolName: stepId ? 'send_email' : null,
        classes: stepId ? ['send'] : [],
        ...extra,
      },
      tx,
    ),
  ).approvalId;
}

async function code(p: Promise<unknown> | (() => unknown)): Promise<string | undefined> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (error) {
    return isKodaError(error) ? error.code : String(error);
  }
  return undefined;
}

const events = (name: string) =>
  t.db.conn.prepare('select payload from events where name = ?').pluck().all(name) as string[];

describe('approval side effects', () => {
  it('replaces an edited skill decision and exposes only a validated skill id', async () => {
    addRun(RUN1, []);
    const skillId = t.ids.next('skl');
    const raiseSkill = (subjectRef: string) => raise('skill.write', RUN1, null, { subjectRef });
    const first = raiseSkill(skillId);
    expect(approvals.get(first)).toMatchObject({ skillId });
    expect(approvals.get(raiseSkill('not-an-id'))).not.toHaveProperty('skillId');
    const memory = raise('memory.write', RUN1, null, { subjectRef: skillId });
    expect(approvals.get(memory)).not.toHaveProperty('skillId');
    expect(t.db.write((tx) => approvals.supersedeProposal(tx, first))).toBe(true);
    const replacement = raiseSkill(skillId);
    await expect(
      approvals.answer({ approvalId: first, answer: 'allow-once' }, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'approval.already_resolved' });
    expect(approvals.get(replacement)).toMatchObject({ state: 'pending', skillId });
  });

  it('supersedes only the requested memory card and never authorizes its replacement', async () => {
    addRun(RUN1, [STP1]);
    const resolved: string[] = [];
    approvals = build((_tx, id) => {
      resolved.push(id);
    });
    const card = raise('memory.write', RUN1, null);
    const unrelated = raise('tool', RUN1, STP1);
    const replace = (id: string) => t.db.write((tx) => approvals.supersedeProposal(tx, id));
    expect(replace(unrelated)).toBe(false);
    expect(replace(card)).toBe(true);
    expect(replace(card)).toBe(false);
    const replacement = raise('memory.write', RUN1, null);
    expect(approvals.get(card)).toMatchObject({
      state: 'cancelled',
      resolutionReason: 'superseded',
    });
    await expect(
      approvals.answer({ approvalId: card, answer: 'allow-once' }, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'approval.already_resolved' });
    expect(resolved).toEqual([card]);
    expect(approvals.get(unrelated).state).toBe('pending');
    expect(approvals.get(replacement).state).toBe('pending');
  });

  it('persists a pin warning in the decision transaction and replays it without another write', async () => {
    addRun(RUN1, []);
    const seen: string[] = [];
    approvals = build((tx, id) => {
      expect(tx.conn.inTransaction).toBe(true);
      expect(approvals.get(id).state).toBe('answered');
      seen.push(id);
      return 'memory.pin_limit';
    });
    const id = raise('memory.write', RUN1, null);
    const request = { approvalId: id, answer: 'allow-once' } as const;
    for (const service of [approvals, build()]) {
      const out = await service.answer(request, 'local-desktop');
      expect(out).toMatchObject({
        warning: 'memory.pin_limit',
        approval: { details: { warning: 'memory.pin_limit', rows: [] } },
      });
    }
    expect(seen).toEqual([id]);
  });
  it('rolls back the decision when the owner rejects a stale proposal', async () => {
    addRun(RUN1, []);
    approvals = build(() => {
      throw new Error('stale proposal');
    });
    const approvalId = raise('memory.delete', RUN1, null);
    await expect(
      approvals.answer({ approvalId, answer: 'allow-once' }, 'local-desktop'),
    ).rejects.toThrow('stale proposal');
    expect(approvals.get(approvalId).state).toBe('pending');
    expect(events('approval.resolved')).toHaveLength(0);
  });
  it('resolves cancelled and expired proposals exactly once', () => {
    addRun(RUN1, []);
    const states: string[] = [];
    approvals = build((_tx, id) => {
      states.push(approvals.get(id).state);
    });
    approvals.start();
    raise('memory.write', RUN1, null);
    t.db.write((tx) => approvals.cancel({ all: true }, 'kill_switch', tx));
    raise('skill.write', RUN1, null);
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    expect(states).toEqual(['cancelled', 'expired']);
  });
});

describe('raise', () => {
  it('stores the row, the session log line, the event and the expiry from settings', () => {
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1, { options: ['allow-once', 'always-allow', 'deny'] });
    const view = approvals.get(id);
    expect(view.state).toBe('pending');
    expect(view.alwaysOffered).toBe(true);
    expect(view.options).toEqual(['allow-once', 'always-allow', 'deny']);
    expect(Date.parse(view.expiresAt ?? '')).toBe(
      t.clock.now() + TEST_LIMITS.attendedMinutes * MIN,
    );
    expect(log.lines).toEqual([{ sessionId: SESSION, type: 'approval.requested', approvalId: id }]);
    expect(events('approval.requested')).toHaveLength(1);
  });

  it('never offers always-allow in an unattended run', () => {
    addRun(RUN1, [STP1], { unattended: true });
    const id = raise('tool', RUN1, STP1, { options: ['allow-once', 'always-allow', 'deny'] });
    const view = approvals.get(id);
    expect(view.alwaysOffered).toBe(false);
    expect(view.options).not.toContain('always-allow');
    expect(Date.parse(view.expiresAt ?? '')).toBe(
      t.clock.now() + TEST_LIMITS.unattendedMinutes * MIN,
    );
  });

  it('L09 AC 78: a run with eight pending approvals gets its ninth call denied too_many_approvals', async () => {
    const steps = Array.from({ length: MAX_PENDING_PER_RUN + 1 }, (_, i) => tid('stp', i + 1));
    addRun(RUN1, steps);
    for (const s of steps.slice(0, MAX_PENDING_PER_RUN)) raise('tool', RUN1, s);
    const last = steps.at(-1) ?? '';
    await expect(code(() => raise('tool', RUN1, last))).resolves.toBe('guardrail.denied');
    expect(approvals.list({ state: 'pending' }).items).toHaveLength(MAX_PENDING_PER_RUN);
  });
});

describe('answer', () => {
  it('L09 AC 6: always-allow on a spend approval fails approval.always_not_offered', async () => {
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1, {
      classes: ['spend'],
      reasonCodes: ['spend'],
      alwaysOffered: false,
      options: ['allow-once', 'deny'],
    });
    await expect(
      code(approvals.answer({ approvalId: id, answer: 'always-allow' }, 'local-desktop')),
    ).resolves.toBe('approval.always_not_offered');
    expect(approvals.get(id).state).toBe('pending');
  });

  it('L09 AC 15: two concurrent answers — exactly one succeeds, the other is already_resolved', async () => {
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1, { options: ['allow-once', 'deny'] });
    const results = await Promise.allSettled([
      approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop'),
      approvals.answer({ approvalId: id, answer: 'deny' }, DEVICE),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const reason: unknown = failed[0]?.status === 'rejected' ? failed[0].reason : undefined;
    expect(isKodaError(reason) && reason.code).toBe('approval.already_resolved');
    expect(calls.log).toEqual([{ stepId: STP1, kind: 'allow' }]);
    expect(runs.log.filter((e) => e.type === 'answered')).toHaveLength(1);
    // The same answer again is an idempotent replay.
    const replay = await approvals.answer(
      { approvalId: id, answer: 'allow-once' },
      'local-desktop',
    );
    expect(replay.approval.state).toBe('answered');
  });

  it('L09 AC 68: always-allow while locked runs the call once, ruleCreated false, no rule row', async () => {
    vault.state.unlocked = false;
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1, { options: ['allow-once', 'always-allow', 'deny'] });
    const out = await approvals.answer({ approvalId: id, answer: 'always-allow' }, 'local-desktop');
    expect(out.ruleCreated).toBe(false);
    expect(out.approval.ruleId).toBeNull();
    expect(rules.committed).toEqual([]);
    expect(calls.log).toEqual([{ stepId: STP1, kind: 'allow' }]);
  });

  it('always-allow while unlocked commits the rule in the answer transaction', async () => {
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1, {
      options: ['allow-once', 'always-allow', 'deny'],
      proposedRule: { effect: 'allow', matcher: { kind: 'host', host: 'example.com' } },
    });
    const out = await approvals.answer({ approvalId: id, answer: 'always-allow' }, 'local-desktop');
    expect(out.ruleCreated).toBe(true);
    expect(rules.committed).toEqual([
      { approvalId: id, status: 'active', id: out.approval.ruleId },
    ]);
  });

  it('a device may not answer a local-desktop-only kind', async () => {
    addRun(RUN1, [STP1]);
    calls.setInfo(STP1, { status: 'unknown' });
    const id = raise('outcome_unknown', RUN1, STP1);
    await expect(code(approvals.answer({ approvalId: id, answer: 'skip' }, DEVICE))).resolves.toBe(
      'approval.forbidden_principal',
    );
  });

  it('L23 AC 10: a grant for the session is one answer that saves nothing about the tool', async () => {
    addRun(RUN1, [STP1, STP2]);
    const id = raise('tool', RUN1, STP1, { classes: ['computer'], sessionOffered: true });
    expect(approvals.get(id).options).toEqual(['allow-once', 'allow-session', 'deny']);
    const said = await approvals.answer(
      { approvalId: id, answer: 'allow-session' },
      'local-desktop',
    );
    expect(said).toMatchObject({ ruleCreated: false, approval: { answer: 'allow-session' } });
    expect(calls.log).toEqual([{ stepId: STP1, kind: 'allow' }]);
    expect(events('approval.resolved').at(-1)).toContain('"allow-session"');
    // What waits for the row reads a plain yes.
    const row = t.db.conn.prepare('select answer, session_grant from approvals where id = ?');
    expect(row.get(id)).toEqual({ answer: 'allow-once', session_grant: 1 });
    for (const table of ['guardrail_first_use', 'guardrail_rules'])
      expect(t.db.conn.prepare(`select count(*) from ${table}`).pluck().get()).toBe(0);
    expect(rules.committed).toEqual([]);
    // The same answer again is a replay. A plain yes is another answer.
    await approvals.answer({ approvalId: id, answer: 'allow-session' }, 'local-desktop');
    const other = { approvalId: id, answer: 'allow-once' } as const;
    expect(await code(approvals.answer(other, 'local-desktop'))).toBe('approval.already_resolved');
    // The closest yes: it counts as first use of the tool.
    const plain = raise('tool', RUN1, STP2, { classes: ['computer'], sessionOffered: true });
    await approvals.answer({ approvalId: plain, answer: 'allow-once' }, 'local-desktop');
    expect(t.db.conn.prepare('select count(*) from guardrail_first_use').pluck().get()).toBe(1);
  });

  it('L23 §5.5: a grant for the session is refused where the question did not offer it', async () => {
    addRun(RUN1, [STP1]);
    addRun(RUN2, [STP2], { unattended: true });
    const answer = (id: string, by: Parameters<typeof approvals.answer>[1] = 'local-desktop') =>
      code(approvals.answer({ approvalId: id, answer: 'allow-session' }, by));
    const asked = [
      raise('tool', RUN1, STP1),
      // Naming the answer is no offer, and no other kind has it.
      raise('tool', RUN1, STP1, { options: ['allow-once', 'allow-session', 'deny'] }),
      raise('egress', RUN1, STP1, { sessionOffered: true }),
      raise('instructions.write', RUN1, STP1, { sessionOffered: true }),
      raise('tool', RUN2, STP2, { sessionOffered: true }),
    ];
    for (const id of asked) {
      expect(approvals.get(id).options).not.toContain('allow-session');
      expect(await answer(id)).toBe('approval.invalid_answer');
      expect(approvals.get(id).state).toBe('pending');
    }
    // A phone and a chat give one yes at a time (R4587).
    const offered = raise('tool', RUN1, STP1, { sessionOffered: true });
    expect(await answer(offered, DEVICE)).toBe('approval.forbidden_principal');
    expect(await answer(offered)).toBeUndefined();
  });

  it('L23 AC 3: a request can keep an approval for this computer, and nothing can widen it', async () => {
    addRun(RUN1, []);
    const id = raise('tool', RUN1, null, { answerableBy: 'local-desktop' });
    expect(approvals.accessRow(id)).toEqual({ answerableBy: 'local-desktop' });
    const answer = (by: Parameters<typeof approvals.answer>[1]) =>
      code(approvals.answer({ approvalId: id, answer: 'allow-once' }, by));
    expect(await answer(DEVICE)).toBe('approval.forbidden_principal');
    expect(approvals.get(id).state).toBe('pending');
    const said = t.db.conn
      .prepare("select payload from events where name = 'approval.requested' order by seq desc")
      .pluck()
      .get() as string;
    expect(JSON.parse(said)).toMatchObject({ approvalId: id, answerableBy: 'local-desktop' });
    await approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop');
    expect(approvals.get(id).state).toBe('answered');
  });

  it('a retry of an expired question without a step lets the run ask again itself', () => {
    addRun(RUN1, []);
    approvals.start();
    const id = raise('tool', RUN1, null, { answerableBy: 'local-desktop' });
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    expect(approvals.get(id).state).toBe('expired');
    // A copy would be a question that nobody waits for.
    approvals.retry(id, 'local-desktop');
    expect(approvals.list({ state: 'pending' }).items).toEqual([]);
    expect(runs.get(RUN1)?.status).toBe('queued');
  });

  it('without that request the kind decides, as before', async () => {
    addRun(RUN1, [STP1]);
    addRun(RUN2, [STP2]);
    const id = raise('tool', RUN1, STP1);
    expect(approvals.accessRow(id)).toEqual({ answerableBy: 'any' });
    await approvals.answer({ approvalId: id, answer: 'allow-once' }, DEVICE);
    expect(approvals.get(id).state).toBe('answered');
    const unknown = raise('outcome_unknown', RUN2, STP2);
    expect(approvals.accessRow(unknown)).toEqual({ answerableBy: 'local-desktop' });
  });

  it('a question without a step can be taken back and does not touch the others', () => {
    addRun(RUN1, [STP1]);
    const own = raise('tool', RUN1, null);
    const other = raise('tool', RUN1, STP1);
    expect(t.db.write((tx) => approvals.withdraw(tx, other))).toBe(false);
    expect(t.db.write((tx) => approvals.withdraw(tx, own))).toBe(true);
    expect(t.db.write((tx) => approvals.withdraw(tx, own))).toBe(false);
    expect([approvals.get(own).state, approvals.get(other).state]).toEqual([
      'cancelled',
      'pending',
    ]);
  });

  it('L06 AC 36: extend on a budget approval resumes the run and extends the root run; stop cancels', async () => {
    addRun(RUN1, []);
    addRun(RUN2, []);
    const a = raise('budget', RUN1, null);
    await approvals.answer({ approvalId: a, answer: 'extend' }, 'local-desktop');
    expect(budgets.extended).toEqual([RUN1]);
    expect(runs.get(RUN1)?.status).toBe('running');
    const b = raise('budget', RUN2, null);
    await approvals.answer({ approvalId: b, answer: 'stop' }, 'local-desktop');
    expect(runs.get(RUN2)?.status).toBe('cancelled');
  });
});

describe('expiry', () => {
  it('L09 AC 16 / L06 AC 33: expiry denies the call, holds the run approval-expired and never runs the tool', () => {
    addRun(RUN1, [STP1]);
    addRun(RUN2, [STP2], { unattended: true });
    approvals.start();
    const attended = raise('tool', RUN1, STP1);
    const unattended = raise('tool', RUN2, STP2);
    t.clock.advance(TEST_LIMITS.unattendedMinutes * MIN);
    expect(approvals.get(unattended).state).toBe('expired');
    expect(approvals.get(attended).state).toBe('pending');
    expect(runs.get(RUN2)?.holdReason).toBe('approval-expired');
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    expect(approvals.get(attended).state).toBe('expired');
    expect(runs.get(RUN1)).toMatchObject({ status: 'held', holdReason: 'approval-expired' });
    expect(calls.log).toEqual([
      { stepId: STP2, kind: 'deny', reason: 'approval_expired' },
      { stepId: STP1, kind: 'deny', reason: 'approval_expired' },
    ]);
    expect(events('approval.expired')).toHaveLength(2);
  });

  it('L09 AC 16: a late answer after expiry fails approval.expired and runs nothing', async () => {
    addRun(RUN1, [STP1]);
    approvals.start();
    const id = raise('tool', RUN1, STP1);
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    await expect(
      code(approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop')),
    ).resolves.toBe('approval.expired');
    expect(calls.log.some((e) => e.kind === 'allow')).toBe(false);
  });

  it('adv-m3 guardrails #24: an answer past expires_at fails approval.expired even when the timer is late', async () => {
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1);
    // The expiry timer does not fire (a machine that slept): stopped before the clock moves.
    approvals.stop();
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    await expect(
      code(approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop')),
    ).resolves.toBe('approval.expired');
    expect(calls.log.some((e) => e.kind === 'allow')).toBe(false);
    expect(approvals.get(id).state).not.toBe('answered');
  });

  it('the boot sweep expires rows that fell due while the Core was down', () => {
    addRun(RUN1, [STP1]);
    const id = raise('tool', RUN1, STP1);
    approvals.stop();
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN + 1);
    approvals = build();
    expect(approvals.start()).toEqual([id]);
    expect(runs.get(RUN1)?.holdReason).toBe('approval-expired');
  });

  it('L09 AC 47: outcome_unknown expires at the unattended expiry and never for an attended run', async () => {
    addRun(RUN1, [STP1], { unattended: true });
    addRun(RUN2, [STP2]);
    calls.setInfo(STP1, { status: 'unknown' });
    approvals.start();
    const unattended = raise('outcome_unknown', RUN1, STP1);
    const attended = raise('outcome_unknown', RUN2, STP2);
    expect(approvals.get(attended).expiresAt).toBeNull();
    t.clock.advance(TEST_LIMITS.unattendedMinutes * MIN);
    expect(approvals.get(unattended).state).toBe('expired');
    expect(runs.get(RUN1)?.holdReason).toBe('approval-expired');
    await expect(code(() => approvals.continueWithout(unattended))).resolves.toBe(
      'approval.not_continuable',
    );
    await expect(code(() => approvals.retry(unattended, DEVICE))).resolves.toBe(
      'approval.forbidden_principal',
    );
    const again = approvals.retry(unattended, 'local-desktop').value;
    expect('id' in again && again.state).toBe('pending');
  });
});

describe('retry and continue without it', () => {
  it('L09 AC 78 / L20 AC 21: a retry without the prepared facts keeps the original Bitbucket warning and revision', () => {
    addRun(RUN1, [STP1]);
    approvals.start();
    const warning = {
      labelKey: 'guardrails.detail.nonAtomicHead',
      value: 'merge · ' + 'b'.repeat(40) + ' · org/project #3',
    };
    const id = raise('tool', RUN1, STP1, {
      toolName: 'pr_merge',
      classes: ['network', 'publish'],
      details: { rows: [warning], external: false, global: false },
    });
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    calls.decideNext(STP1, 'ask', ['grant_ask_first']);
    const out = approvals.retry(id, 'local-desktop').value;
    expect(out).toMatchObject({
      state: 'pending',
      alwaysOffered: false,
      details: { rows: [warning] },
    });
  });

  async function expiredTool(
    runId = RUN1,
    step = STP1,
    fields: Parameters<typeof runs.add>[1] = {},
  ) {
    addRun(runId, [step], fields);
    approvals.start();
    const id = raise('tool', runId, step);
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    expect(approvals.get(id).state).toBe('expired');
    return Promise.resolve(id);
  }

  it('L09 AC 16 / L06 AC 33: retry makes a new pending approval and the run waiting_approval', async () => {
    const id = await expiredTool();
    calls.decideNext(STP1, 'ask');
    const out = approvals.retry(id, 'local-desktop').value;
    expect('id' in out && out.state).toBe('pending');
    expect(runs.get(RUN1)?.status).toBe('waiting_approval');
  });

  it('L09 AC 16 / L06 AC 33: continueWithout queues the run with the denial', async () => {
    const id = await expiredTool();
    approvals.continueWithout(id);
    expect(runs.get(RUN1)?.status).toBe('queued');
    expect(runs.log.at(-1)).toEqual({ type: 'continuedWithout', runId: RUN1, approvalId: id });
  });

  it('L09 AC 78 / L06 AC 68: two retries on the same expired approval return the same pending approval', async () => {
    const id = await expiredTool();
    calls.decideNext(STP1, 'ask');
    const first = approvals.retry(id, 'local-desktop').value;
    const second = approvals.retry(id, 'local-desktop').value;
    expect('id' in first && 'id' in second && first.id === second.id).toBe(true);
    expect(approvals.list({ state: 'pending' }).items).toHaveLength(1);
  });

  it('L09 AC 78: retry decides again — a call allowed meanwhile runs without asking', async () => {
    const id = await expiredTool();
    calls.decideNext(STP1, 'allow', ['rule_allow']);
    expect(approvals.retry(id, 'local-desktop').value).toEqual({ ok: true });
    expect(approvals.list({ state: 'pending' }).items).toHaveLength(0);
    expect(runs.get(RUN1)?.status).toBe('queued');
    expect(calls.log.filter((e) => e.kind === 'allow')).toHaveLength(1);
  });

  it('L09 AC 78 / L06 AC 68: retry after the call is denied meanwhile delivers the denial and queues', async () => {
    const id = await expiredTool();
    calls.decideNext(STP1, 'deny', ['agent_flag_off']);
    expect(approvals.retry(id, 'local-desktop').value).toEqual({ ok: true });
    expect(calls.log.at(-1)).toEqual({ stepId: STP1, kind: 'deny', reason: 'policy' });
    expect(runs.get(RUN1)?.status).toBe('queued');
  });

  it('L09 AC 78: retry or continue without it while the kill switch is engaged fails guardrail.killed', async () => {
    const id = await expiredTool();
    kill.state.engaged = true;
    await expect(code(() => approvals.retry(id, 'local-desktop'))).resolves.toBe(
      'guardrail.killed',
    );
    await expect(code(() => approvals.continueWithout(id))).resolves.toBe('guardrail.killed');
  });

  it('r2 N8: retry preserves the private limit cause without displaying a target', () => {
    addRun(RUN1, []);
    approvals.start();
    const id = raise('limit', RUN1, null, { subjectRef: 'wall_time' });
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    const retry = approvals.retry(id, 'local-desktop').value;
    if (!('kind' in retry)) throw new Error('missing retry');
    expect(retry.target).toBeNull();
    expect(retry).not.toHaveProperty('subjectRef');
    const subject = t.db.conn.prepare('select subject_ref from approvals where id = ?').pluck();
    expect(subject.get(retry.id)).toBe('wall_time');
  });

  it('L09 AC 78 / L06 AC 68: continueWithout on an expired limit or budget approval is not_continuable', async () => {
    addRun(RUN1, []);
    addRun(RUN2, []);
    approvals.start();
    const limit = raise('limit', RUN1, null);
    const budget = raise('budget', RUN2, null);
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    await expect(code(() => approvals.continueWithout(limit))).resolves.toBe(
      'approval.not_continuable',
    );
    await expect(code(() => approvals.continueWithout(budget))).resolves.toBe(
      'approval.not_continuable',
    );
    // Retry of a native budget approval raises a copy and waits again.
    const again = approvals.retry(budget, 'local-desktop').value;
    expect('kind' in again && again.kind).toBe('budget');
    expect(runs.get(RUN2)?.status).toBe('waiting_approval');
  });

  const waits = () => t.db.conn.prepare('select * from approval_retry_waits').all();

  it('L09 AC 47: a rolled-back Retry leaves no live grant', async () => {
    const id = await expiredTool(RUN1, STP1, { runtime: 'external' });
    const retried = runs.retried;
    runs.retried = () => {
      throw new Error('transaction failed');
    };
    expect(() => approvals.retry(id, 'local-desktop')).toThrow('transaction failed');
    runs.retried = retried;
    expect(
      approvals.consumeRetryGrant(
        RUN1,
        { toolName: 'send_email', inputHash: 'a'.repeat(64) },
        {
          decision: 'ask',
          reasonCodes: ['mode_ask'],
          effectiveMode: 'ask',
          taint: 'clean',
          ruleId: null,
          details: null,
        },
      ),
    ).toBe(false);
    expect(waits()).toEqual([]);
  });

  it('L09 AC 47: an external tool retry queues the run with a one-turn grant for the identical repeat', async () => {
    const id = await expiredTool(RUN1, STP1, { runtime: 'external' });
    expect(approvals.retry(id, 'local-desktop').value).toEqual({ ok: true });
    expect(runs.get(RUN1)?.status).toBe('queued');
    const ask = {
      decision: 'ask' as const,
      reasonCodes: ['mode_ask' as const],
      effectiveMode: 'ask' as const,
      taint: 'clean' as const,
      ruleId: null,
      details: null,
    };
    const digest = 'a'.repeat(64);
    expect(waits()).toEqual([{ run_id: RUN1 }]);
    expect(approvals.retryApprovalId?.(RUN1)).toBe(id);
    expect(approvals.retryApprovalId?.(RUN2)).toBeUndefined();
    // A changed input asks.
    expect(
      approvals.consumeRetryGrant(RUN1, { toolName: 'send_email', inputHash: 'b'.repeat(64) }, ask),
    ).toBe(false);
    expect(
      approvals.consumeRuntimeRetry(RUN1, { toolName: 'send_email', inputHash: digest }, ask),
    ).toBe(id);
    expect(waits()).toEqual([]);
    expect(approvals.retryApprovalId?.(RUN1)).toBeUndefined();
    // Allowed once only.
    expect(
      approvals.consumeRetryGrant(RUN1, { toolName: 'send_email', inputHash: digest }, ask),
    ).toBe(false);
  });

  it('L09 AC 47: taint acquired between expiry and retry makes the identical repeat ask', async () => {
    const id = await expiredTool(RUN1, STP1, { runtime: 'external' });
    approvals.retry(id, 'local-desktop');
    const tainted = {
      decision: 'ask' as const,
      reasonCodes: ['tainted_sensitive' as const],
      effectiveMode: 'ask' as const,
      taint: 'tainted' as const,
      ruleId: null,
      details: null,
    };
    expect(
      approvals.consumeRetryGrant(
        RUN1,
        { toolName: 'send_email', inputHash: 'a'.repeat(64) },
        tainted,
      ),
    ).toBe(false);
  });

  it('L09 AC 47: the grant is gone after the turn', async () => {
    const id = await expiredTool(RUN1, STP1, { runtime: 'external' });
    approvals.retry(id, 'local-desktop');
    approvals.endTurn(RUN1);
    expect(waits()).toEqual([]);
    const ask = {
      decision: 'ask' as const,
      reasonCodes: ['mode_ask' as const],
      effectiveMode: 'ask' as const,
      taint: 'clean' as const,
      ruleId: null,
      details: null,
    };
    expect(
      approvals.consumeRetryGrant(RUN1, { toolName: 'send_email', inputHash: 'a'.repeat(64) }, ask),
    ).toBe(false);
  });

  it('L09 AC 47: stopping an external run retires retry authority only after commit', async () => {
    const id = await expiredTool(RUN1, STP1, { runtime: 'external' });
    approvals.retry(id, 'local-desktop');
    const cancel = (tx: Parameters<typeof approvals.cancel>[2]) =>
      approvals.cancel({ runId: RUN1 }, 'run_stopped', tx);
    expect(() =>
      t.db.write((tx) => {
        cancel(tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(waits()).toEqual([{ run_id: RUN1 }]);
    expect(approvals.retryApprovalId?.(RUN1)).toBe(id);
    t.db.write(cancel);
    expect(approvals.retryApprovalId?.(RUN1)).toBeUndefined();
    expect(waits()).toEqual([]);
    expect(
      approvals.consumeRuntimeRetry(
        RUN1,
        { toolName: 'send_email', inputHash: 'a'.repeat(64) },
        {
          decision: 'ask',
          reasonCodes: ['mode_ask'],
          effectiveMode: 'ask',
          taint: 'clean',
          ruleId: null,
          details: null,
        },
      ),
    ).toBeNull();
  });

  it('L09 AC 47: retry of an expired budget approval on an external run re-raises it before the turn', async () => {
    addRun(RUN1, [], { runtime: 'external' });
    approvals.start();
    const id = raise('budget', RUN1, null);
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    expect(approvals.retry(id, 'local-desktop').value).toEqual({ ok: true });
    expect(runs.get(RUN1)?.status).toBe('queued');
    expect(waits()).toEqual([{ run_id: RUN1 }]);
    expect(() =>
      t.db.write((tx) => {
        approvals.reraiseBeforeTurn(RUN1, tx);
        throw new Error('turn rejected');
      }),
    ).toThrow('turn rejected');
    expect(waits()).toEqual([{ run_id: RUN1 }]);
    const again = t.db.write((tx) => approvals.reraiseBeforeTurn(RUN1, tx));
    expect(waits()).toEqual([]);
    expect(again && approvals.get(again)).toMatchObject({ kind: 'budget', state: 'pending' });
  });
});

describe('cancel passes', () => {
  const cancelRuntime = (id: string, stepId: string) =>
    t.db.write((tx) => approvals.cancelRuntime(tx, id, stepId));

  it('L09 §5.8: disconnect denies just its step and releases only the last blocker', () => {
    addRun(RUN1, [STP1, STP2], { runtime: 'external' });
    const first = raise('tool', RUN1, STP1);
    const second = raise('instructions.write', RUN1, STP2);
    expect(cancelRuntime(first, STP2)).toBe(false);
    expect(cancelRuntime(first, STP1)).toBe(true);
    expect(cancelRuntime(first, STP1)).toBe(false);
    expect(approvals.get(first)).toMatchObject({
      state: 'cancelled',
      resolutionReason: 'superseded',
    });
    expect(approvals.get(second).state).toBe('pending');
    expect(runs.log).toEqual([]);
    expect(calls.log).toEqual([{ stepId: STP1, kind: 'deny', reason: 'superseded' }]);
    expect(cancelRuntime(second, STP2)).toBe(true);
    expect(runs.log).toEqual([
      { type: 'answered', runId: RUN1, approvalId: second, answer: 'deny', effect: 'resume' },
    ]);
    expect(events('approval.resolved')).toHaveLength(2);
  });

  it('L09 §5.8: disconnect leaves native, already answered and stopped calls alone', async () => {
    addRun(RUN1, [STP1]);
    const native = raise('tool', RUN1, STP1);
    expect(cancelRuntime(native, STP1)).toBe(false);
    addRun(RUN2, [STP2], { runtime: 'external' });
    const id = raise('tool', RUN2, STP2);
    await approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop');
    expect(cancelRuntime(id, STP2)).toBe(false);
    expect(calls.log).toEqual([{ stepId: STP2, kind: 'allow' }]);
    expect(approvals.get(native).state).toBe('pending');
    const stopped = raise('tool', RUN2, STP2);
    t.db.write((tx) => approvals.cancel({ runId: RUN2 }, 'run_stopped', tx));
    expect(cancelRuntime(stopped, STP2)).toBe(false);
    expect(approvals.get(stopped).resolutionReason).toBe('run_stopped');
    expect(runs.log).toHaveLength(1);
  });

  it('L09 AC 17: a new user message supersedes pending blocking approvals and denies their calls', () => {
    addRun(RUN1, [STP1, STP2]);
    const a = raise('tool', RUN1, STP1);
    const b = raise('tool', RUN1, STP2);
    const out = t.db.write((tx) => approvals.supersede(RUN1, tx));
    expect(out).toEqual({ superseded: [a, b], steerWaits: false });
    expect(approvals.get(a)).toMatchObject({ state: 'cancelled', resolutionReason: 'superseded' });
    expect(calls.log).toEqual([
      { stepId: STP1, kind: 'deny', reason: 'superseded' },
      { stepId: STP2, kind: 'deny', reason: 'superseded' },
    ]);
  });

  it('L09 AC 17: an outcome_unknown approval stays pending and the steer waits', () => {
    addRun(RUN1, [STP1, STP2]);
    const tool = raise('tool', RUN1, STP1);
    const unknown = raise('outcome_unknown', RUN1, STP2);
    expect(t.db.write((tx) => approvals.supersede(RUN1, tx))).toEqual({
      superseded: [],
      steerWaits: true,
    });
    expect(approvals.get(tool).state).toBe('pending');
    expect(approvals.get(unknown).state).toBe('pending');
  });

  it('L06 AC 35: the kill switch cancels pending approvals except outcome_unknown', () => {
    addRun(RUN1, [STP1]);
    addRun(RUN2, [STP2]);
    const tool = raise('tool', RUN1, STP1);
    const unknown = raise('outcome_unknown', RUN2, STP2);
    const cancelled = t.db.write((tx) => approvals.cancel({ all: true }, 'kill_switch', tx));
    expect(cancelled).toEqual([tool]);
    expect(approvals.get(tool)).toMatchObject({
      state: 'cancelled',
      resolutionReason: 'kill_switch',
    });
    expect(approvals.get(unknown).state).toBe('pending');
  });

  it.each(['cancelled', 'completed', 'failed'])(
    'L06 §6.2: a pending replay loses run_again when its run becomes %s',
    async (status) => {
      addRun(RUN1, [STP1]);
      calls.setInfo(STP1, { status: 'unknown' });
      const approvalId = raise('outcome_unknown', RUN1, STP1);
      expect(approvals.get(approvalId).options).toContain('run_again');
      runs.add(RUN1, { status });
      const replay = { approvalId, answer: 'run_again' as const };
      await expect(code(approvals.answer(replay, 'local-desktop'))).resolves.toBe(
        'approval.invalid_answer',
      );
      expect(calls.log).toEqual([]);
      expect(approvals.get(approvalId)).toMatchObject({
        state: 'pending',
        options: ['happened', 'skip'],
      });
      expect(approvals.list({ state: 'pending' }).items[0]?.options).toEqual(['happened', 'skip']);
      await approvals.answer({ approvalId, answer: 'skip' }, 'local-desktop');
      expect(calls.log).toEqual([{ stepId: STP1, kind: 'resolve', resolution: 'skip' }]);
      expect(runs.log).toEqual([]);
      expect(runs.get(RUN1)?.status).toBe(status);
    },
  );

  it('L06 §5.5: expiry and Retry of an unknown outcome leave a cancelled run final', () => {
    addRun(RUN1, [STP1], { unattended: true });
    calls.setInfo(STP1, { status: 'unknown' });
    approvals.start();
    const id = raise('outcome_unknown', RUN1, STP1);
    runs.add(RUN1, { status: 'cancelled', unattended: true });
    t.clock.advance(TEST_LIMITS.unattendedMinutes * MIN);
    expect(approvals.get(id).state).toBe('expired');
    const retried = approvals.retry(id, 'local-desktop').value;
    expect(retried).toMatchObject({ state: 'pending', options: ['happened', 'skip'] });
    expect(runs.get(RUN1)?.status).toBe('cancelled');
    expect(runs.log).toEqual([]);
    expect(calls.log).toEqual([]);
  });

  it.each(['paused', 'interrupted', 'held'])(
    'L06 row 19b: a Koda call can still be replayed on a %s run',
    async (status) => {
      addRun(RUN1, [STP1], { status });
      calls.setInfo(STP1, { status: 'unknown' });
      const approvalId = raise('outcome_unknown', RUN1, STP1);
      expect(approvals.get(approvalId).options).toEqual(['happened', 'run_again', 'skip']);
      await approvals.answer({ approvalId, answer: 'run_again' }, 'local-desktop');
      expect(calls.log).toEqual([{ stepId: STP1, kind: 'resolve', resolution: 'run_again' }]);
    },
  );

  it('L06 §6.2: even an explicit replay request cannot widen a runtime-executed call', async () => {
    addRun(RUN1, [STP1], { runtime: 'external' });
    calls.setInfo(STP1, { status: 'unknown', executor: 'runtime' });
    const approvalId = raise('outcome_unknown', RUN1, STP1, {
      runAgain: true,
      options: ['happened', 'run_again', 'skip'],
    });
    expect(approvals.get(approvalId).options).toEqual(['happened', 'skip']);
    await expect(
      code(approvals.answer({ approvalId, answer: 'run_again' }, 'local-desktop')),
    ).resolves.toBe('approval.invalid_answer');
    expect(calls.log).toEqual([]);
  });

  it('L09 AC 32: an outcome_unknown approval is answerable at the desktop while killed; run_again fails', async () => {
    addRun(RUN1, [STP1]);
    calls.setInfo(STP1, { status: 'unknown' });
    const id = raise('outcome_unknown', RUN1, STP1, { runAgain: true });
    kill.state.engaged = true;
    await expect(
      code(approvals.answer({ approvalId: id, answer: 'run_again' }, 'local-desktop')),
    ).resolves.toBe('guardrail.killed');
    await approvals.answer({ approvalId: id, answer: 'skip' }, 'local-desktop');
    expect(calls.log).toEqual([{ stepId: STP1, kind: 'resolve', resolution: 'skip' }]);
  });
});

describe('list', () => {
  it('pages newest first and rejects a malformed cursor', async () => {
    addRun(RUN1, [STP1, STP2]);
    const a = raise('tool', RUN1, STP1);
    t.clock.advance(1000);
    const b = raise('tool', RUN1, STP2);
    const page = approvals.list({ state: 'pending' });
    expect(page.items.map((i) => i.id)).toEqual([b, a]);
    expect(page.nextCursor).toBeNull();
    await expect(code(() => approvals.list({ state: 'pending', cursor: '!!' }))).resolves.toBe(
      'rpc.invalid_input',
    );
    expect(approvals.accessRow(a)).toEqual({ answerableBy: 'any' });
    expect(approvals.accessRow(tid('apr', 999))).toBeUndefined();
  });
});

describe('L09 AC 45: post-command instruction review', () => {
  function review() {
    return raise('instructions.write', RUN1, null, {
      postCommand: true,
      reasonCodes: ['persistent_instructions'],
    });
  }

  it('does not re-run a finished command or resume its run', async () => {
    addRun(RUN1, [STP1], { status: 'completed' });
    const id = review();
    expect(approvals.get(id)).toMatchObject({
      blocking: false,
      stepId: null,
      options: ['allow-once', 'deny'],
    });
    await approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop');
    expect(calls.log).toEqual([]);
    expect(runs.log).toEqual([]);
    const normal = raise('instructions.write', RUN1, STP1);
    expect(approvals.get(normal).blocking).toBe(true);
  });

  it('keeps a completed command review when restart cancels its interrupted run calls', async () => {
    addRun(RUN1, [STP1]);
    const normal = raise('instructions.write', RUN1, STP1);
    const id = review();
    const cancelled = t.db.write((tx) => approvals.cancel({ runId: RUN1 }, 'core_restart', tx));
    expect(cancelled).toEqual([normal]);
    expect(approvals.get(id).state).toBe('pending');
    await approvals.answer({ approvalId: id, answer: 'allow-once' }, 'local-desktop');
  });

  it('neither consumes a blocking slot nor releases another call on expiry', async () => {
    const steps = Array.from({ length: MAX_PENDING_PER_RUN }, (_, i) => tid('stp', i + 1));
    addRun(RUN1, steps);
    for (const step of steps) raise('tool', RUN1, step);
    const id = review();
    t.clock.advance(TEST_LIMITS.attendedMinutes * MIN);
    expect(approvals.get(id).state).toBe('expired');
    await expect(code(() => approvals.continueWithout(id))).resolves.toBe(
      'approval.not_continuable',
    );
    await expect(code(() => approvals.retry(id, 'local-desktop'))).resolves.toBe(
      'approval.not_continuable',
    );
    expect(runs.log.some((event) => event.approvalId === id)).toBe(false);
  });
});

it('L15 AC 17: a frame approval blocks its action without reviving a completed run', async () => {
  addRun(RUN1, [STP1, STP2], { status: 'completed' });
  const id = raise('tool', RUN1, STP1, { mcpApp: true });
  const other = raise('tool', RUN1, STP2);
  expect(approvals.get(id)).toMatchObject({ blocking: false });
  t.db.write((tx) => approvals.cancelApp(tx, id));
  expect(approvals.get(id)).toMatchObject({ state: 'cancelled' });
  expect(approvals.get(other)).toMatchObject({ state: 'pending', blocking: true });
});
