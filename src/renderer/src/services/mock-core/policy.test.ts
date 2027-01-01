import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { explain } from './decisions';
import { createMockCore, fixtureId, type MockCore } from '.';

describe('mock policy writes', () => {
  let mock: MockCore;
  beforeEach(() => {
    vi.useFakeTimers();
    mock = createMockCore({ params: new URLSearchParams('live=off') });
  });
  afterEach(() => {
    mock.dispose();
    vi.useRealTimers();
  });

  it.each(['file', 'directory'] as const)(
    'L09 §5.7.1: literal %s rules use exact path boundaries and access',
    async (scope) => {
      const path = '/home/you/work?space/a*';
      const matcher = { kind: 'literal_path', access: 'write', path, scope } as const;
      const { value } = await mock.client.guardrails.createRule({
        rule: { effect: 'allow', matcher },
      });
      expect(value.preview).toEqual({
        key: 'guardrails.rule.preview.' + scope,
        params: { path, access: 'write' },
      });
      const match = (target: string, name = 'write_file') =>
        explain(mock.state, { agentId: 'agent', name, args: { path: target } }, false).ruleId;
      expect(match(path)).toBe(value.id);
      expect(match(path + '/child')).toBe(scope === 'directory' ? value.id : undefined);
      expect(match(path + '-other')).toBeUndefined();
      expect(match('/home/you/work1space/abc')).toBeUndefined();
      expect(match(path, 'delete_path')).toBeUndefined();
      await expect(
        mock.client.guardrails.createRule({
          rule: { effect: 'allow', matcher: { ...matcher, path: '/home' } },
        }),
      ).rejects.toMatchObject({ code: 'rule.too_broad' });
    },
  );

  it('L01 §5.10: a retry replays the original state after newer writes', async () => {
    const { guardrails } = mock.client;
    const params = { reviewed: true, idempotencyKey: '01JM0CK00000000000000000B1' } as const;
    const initial = await guardrails.reviewIntegrity(params);
    await guardrails.setLimits({ identicalCalls: 2 });
    expect((await guardrails.state({})).limits.identicalCalls).toBe(2);
    expect(await guardrails.reviewIntegrity(params)).toEqual(initial);
  });

  async function pendingWrite() {
    const { sessions, approvals, guardrails } = mock.client;
    await guardrails.setLimits({ attendedMinutes: 60 });
    const {
      value: { runId },
    } = await sessions.send({
      conversationId: fixtureId('cnv', 'dm-nova'),
      text: 'fixture:writeNeedsApproval',
      uploadIds: [],
      delivery: 'queue',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const [approval] = (await approvals.list({ state: 'pending' })).items;
    if (!approval?.expiresAt) throw new Error('missing pending approval');
    const duration = Date.parse(approval.expiresAt) - Date.parse(approval.requestedAt);
    expect(duration).toBe(60 * 60_000);
    return { runId, approvalId: approval.id, expire: () => vi.advanceTimersByTimeAsync(duration) };
  }

  /** The demo has failures of its own. */
  const failures = async (runId: string) =>
    (await mock.client.inbox.list({ filter: 'failed' })).items.filter((row) => row.runId === runId);

  it('L06 row 12: expiry during a pause parks the original call until explicit resume', async () => {
    const { approvals, runs, guardrails, inbox } = mock.client;
    const { runId, approvalId, expire } = await pendingWrite();
    const read = () => runs.get({ id: runId });
    await runs.pause({ runId });
    await expire();
    expect(await read()).toMatchObject({
      state: 'paused',
      resumeTo: 'held',
      holdReason: 'approval-expired',
    });
    await expect(approvals.retry({ approvalId })).rejects.toMatchObject({
      code: 'approval.not_expired',
    });
    expect((await runs.resume({ runId })).value).toMatchObject({
      state: 'held',
      holdReason: 'approval-expired',
    });
    expect(await failures(runId)).toMatchObject([{ variant: 'approval-expired', kind: 'failed' }]);
    const { failed } = await inbox.counts({});
    await guardrails.engageKillSwitch({});
    for (const op of ['retry', 'continueWithout'] as const)
      await expect(approvals[op]({ approvalId })).rejects.toMatchObject({
        code: 'guardrail.killed',
      });
    await guardrails.releaseKillSwitch({ confirm: true });
    await runs.resume({ runId });
    await approvals.continueWithout({ approvalId });
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await read()).state).toBe('completed');
    expect(await inbox.counts({})).toMatchObject({ failed: failed - 1 });
  });

  it.each(['allow', 'deny', 'denyAfterRetry'] as const)(
    'L09 AC 16: Retry rechecks the current rule (%s)',
    async (change) => {
      const { approvals, runs, guardrails, tools } = mock.client;
      const { runId, approvalId, expire } = await pendingWrite();
      await expire();
      if (change === 'allow')
        await guardrails.createRule({
          rule: { effect: 'allow', matcher: { kind: 'path', glob: 'notes.md', access: 'write' } },
        });
      if (change === 'deny') await tools.setOverride({ name: 'write_file', enabled: false });
      const { value } = await approvals.retry({ approvalId });
      if (change === 'denyAfterRetry') {
        if (!('id' in value)) throw new Error('missing second approval');
        await tools.setOverride({ name: 'write_file', enabled: false });
        await approvals.answer({ approvalId: value.id, answer: 'allow-once' });
      } else expect(value).toEqual({ ok: true });
      await vi.advanceTimersByTimeAsync(15_000);
      const run = await runs.get({ id: runId });
      expect(run.state).toBe('completed');
      const steps = run.steps.filter((step) => step.kind === 'tool');
      expect(steps[0]?.status).toBe('denied');
      expect(steps.filter((step) => step.status === 'done')).toHaveLength(
        change === 'allow' ? 1 : 0,
      );
      const { items } = await approvals.list({ state: 'pending' });
      expect(items.filter((row) => row.runId === runId)).toHaveLength(0);
    },
  );

  it('L09 AC 16: a delayed timer cannot admit a click at the deadline', async () => {
    mock.dispose();
    mock = createMockCore({ params: new URLSearchParams('live=on') });
    const { runId, approvalId } = await pendingWrite();
    const { approvals, runs } = mock.client;
    const row = await approvals.get({ approvalId });
    if (!row.expiresAt) throw new Error('missing approval deadline');
    vi.setSystemTime(Date.parse(row.expiresAt));
    await expect(approvals.answer({ approvalId, answer: 'allow-once' })).rejects.toMatchObject({
      code: 'approval.expired',
    });
    expect(await runs.get({ id: runId })).toMatchObject({
      state: 'held',
      holdReason: 'approval-expired',
    });
  });

  it('L09 AC 16: successive expirations leave one notice and one possible call', async () => {
    const { runId, approvalId, expire } = await pendingWrite();
    const { approvals, runs, needsYou } = mock.client;
    await expire();
    const { value } = await approvals.retry({ approvalId });
    if (!('id' in value)) throw new Error('missing second approval');
    await expire();
    expect((await approvals.list({ state: 'expired' })).items).toHaveLength(2);
    expect((await needsYou.list({})).items.filter((row) => row.runId === runId)).toHaveLength(1);
    expect(await failures(runId)).toHaveLength(1);
    await approvals.continueWithout({ approvalId: value.id });
    await vi.advanceTimersByTimeAsync(15_000);
    const run = await runs.get({ id: runId });
    expect(run.steps.filter((step) => step.kind === 'tool')).toMatchObject([{ status: 'denied' }]);
  });

  it('L09 AC 16: stopping a pending call cancels its timer', async () => {
    const { runId, approvalId, expire } = await pendingWrite();
    await mock.client.runs.stop({ runId });
    await expire();
    expect((await mock.client.approvals.get({ approvalId })).state).toBe('cancelled');
    expect((await mock.client.runs.get({ id: runId })).state).toBe('cancelled');
  });

  it('L09 §5.8: a refused rule write leaves the original request answerable', async () => {
    const { guardrails, approvals, sessions, runs } = mock.client;
    const seeded = (await guardrails.rules({})).items.length;
    for (let i = seeded; i < 500; i++)
      await guardrails.createRule({
        rule: { effect: 'ask', matcher: { kind: 'host', host: `fixture-${i}.test` } },
      });
    const {
      value: { runId },
    } = await sessions.send({
      conversationId: fixtureId('cnv', 'dm-nova'),
      text: 'fixture:writeNeedsApproval',
      uploadIds: [],
      delivery: 'queue',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const [approval] = (await approvals.list({ state: 'pending' })).items;
    if (!approval) throw new Error('missing approval');
    const approvalId = approval.id;
    await expect(approvals.answer({ approvalId, answer: 'always-allow' })).rejects.toMatchObject({
      code: 'rule.limit_reached',
    });
    expect((await approvals.get({ approvalId })).state).toBe('pending');
    await approvals.answer({ approvalId, answer: 'allow-once' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await runs.get({ id: runId })).state).toBe('completed');
  });
});
