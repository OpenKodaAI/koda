import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { cliFailure } from './usage';
import { fixture } from './testing';
let h: ReturnType<typeof fixture>;
beforeEach(() => {
  h = fixture(migratedTestDb());
});
afterEach(async () => {
  await h.close();
});
const rows = () => h.db.conn.prepare('select * from usage_events order by rowid').all();
const count = (value: number, seq = 0): RuntimeEvent => ({
  type: 'usage.reported',
  usage: { inputTokens: value },
  threadRef: 'thread-100',
  reportKind: 'cumulative',
  reportSeq: seq,
  estimated: false,
  modelSlug: 'model-a',
});
async function send(...events: RuntimeEvent[]) {
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', model: 'model-a', turnId: turn.turnId, effort: null };
    yield* events;
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  const id = h.send(h.conversationId, 'test').runId;
  await h.driver.start(id);
  return id;
}
it('L05 AC 14: rotation survives rechecks and usage belongs to the actual CLI account', async () => {
  const routing = h.ports.routing;
  if (!routing) throw new Error('Missing route');
  const select = routing.select;
  const rotationFrom = h.ids.next('crd');
  routing.select = (run, unavailable) => {
    const chosen = select(run, unavailable);
    return chosen && { ...chosen, rotationFrom };
  };
  const authorize = vi.spyOn(h.deps, 'authorize');
  const id = await send(count(33));
  expect(h.status(id)).toBe('completed');
  const checks = authorize.mock.calls.filter(([input]) => input.credentialId === h.credentialId);
  expect(checks.length).toBeGreaterThan(1);
  for (const [input] of checks) expect(input).toMatchObject({ rotationFrom });
  expect(rows()).toMatchObject([{ credential_id: h.credentialId, input_tokens: 33 }]);
  expect(h.starts[0]).not.toHaveProperty('rotationFrom');
});

it('L21 AC 10: persists cumulative deltas, ignores a replay, counts a reset as partial, keeps null calls', async () => {
  const listener = vi.fn();
  h.domainBus.on('runtime.usage_reported', listener);
  const id = await send(count(100), count(250, 1), count(100), count(400, 2));
  expect(h.run(id)).toMatchObject({ status: 'completed' });
  await send(count(12));
  expect(rows()).toMatchObject([
    {
      input_tokens: 100,
      calls: null,
      runtime: 'codex',
      source: 'subscription',
      purpose: 'chat',
      run_id: id,
    },
    { input_tokens: 150 },
    { input_tokens: 150 },
    { input_tokens: 12, estimated: 1, estimate_reason: 'partial' },
  ]);
  expect(listener).toHaveBeenCalledTimes(4);
  const stored = h.db.conn.prepare('select * from usage_cumulative').all();
  expect(stored).toHaveLength(1);
  expect(stored).toMatchObject([{ model_slug: 'model-a', totals_json: '{"inputTokens":12}' }]);
  expect(JSON.stringify(stored)).not.toContain('thread-100');
});
it('L21 AC 10: 100, 250, 400, a restart and 450 are deltas; 50 after that is a partial row', async () => {
  await send(count(100), count(250, 1), count(400, 2));
  await h.restart();
  await send(count(450));
  await send(count(50));
  expect(rows()).toMatchObject(
    [100, 150, 150, 50, 50].map((input_tokens, i) => ({
      input_tokens,
      estimated: i === 4 ? 1 : 0,
      estimate_reason: i === 4 ? 'partial' : null,
    })),
  );
});
it('L21 §5.2: a turn with two models writes one row for each, and its replay adds nothing', async () => {
  const usage = (modelSlug: string, reportSeq: number): RuntimeEvent => ({
    type: 'usage.reported',
    usage: { inputTokens: 9, outputTokens: 12 },
    reportKind: 'per-turn',
    estimated: false,
    modelSlug,
    reportSeq,
  });
  await send(usage('model-a', 0), usage('model-b', 1), usage('model-a', 0), usage('model-b', 1));
  const stored = rows() as { model_slug: string; calls: number | null; idempotency_key: string }[];
  expect(stored).toMatchObject([
    { model_slug: 'model-a', calls: null },
    { model_slug: 'model-b', calls: null },
  ]);
  expect(new Set(stored.map((row) => row.idempotency_key)).size).toBe(2);
});
it('L07 AC 21: unknown and explicit zero stay distinct across turns and expose session context and rate limits', async () => {
  await send();
  expect(h.deps.runtimeReport).toHaveBeenLastCalledWith(expect.objectContaining({ usage: null }));
  await send(count(0));
  expect(h.deps.runtimeReport).toHaveBeenLastCalledWith(
    expect.objectContaining({ usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
  );
  const windows = [{ key: 'weekly', used: 0.4, resetsAt: null }];
  await send(
    { type: 'model.changed', slug: 'model-b', effort: null },
    { type: 'context.reported', usedTokens: 88, limitTokens: 500 },
    { type: 'rate_limit.reported', windows },
  );
  expect(h.deps.runtimeReport).toHaveBeenLastCalledWith(
    expect.objectContaining({
      limit: 500,
      usage: { inputTokens: 88, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }),
  );
  expect(h.deps.cliUsage).toHaveBeenCalledWith(h.credentialId, windows);
  expect(rows()).toMatchObject([
    { estimated: 1, estimate_reason: 'no-usage' },
    { estimated: 0, input_tokens: 0 },
    { model_slug: 'model-b' },
  ]);
});
it('L05 AC 15, L21 §5.2: separates reported models and keeps the subscription cost estimate in micro-USD', async () => {
  const usage = {
    type: 'usage.reported' as const,
    usage: { inputTokens: 9, outputTokens: 12 },
    reportSeq: 0,
    estimated: false,
    reportKind: 'per-turn' as const,
  };
  await send(
    { ...usage, modelSlug: 'model-a', costMicro: 123 },
    { ...usage, modelSlug: 'model-b' },
  );
  expect(rows()).toMatchObject([
    { model_slug: 'model-a', input_tokens: 9, output_tokens: 12, cost_source: 'runtime' },
    { model_slug: 'model-b' },
  ]);
});
it('L05 AC 11: checks spending after a live report and interrupts before the budget hold', async () => {
  h.ports.budgets.check = () => (rows().length ? { kind: 'hold' } : { kind: 'ok' });
  const id = await send(count(9));
  expect(h.run(id)).toMatchObject({ status: 'held', hold_reason: 'budget' });
  expect(h.peer.interrupt).toHaveBeenCalledWith(expect.anything(), 'budget');
  expect(rows()).toMatchObject([{ input_tokens: 9 }]);
});

it.each(['extend', 'stop'])(
  'L06 AC 36: releases the CLI before asking to %s an exhausted run',
  async (answer) => {
    const raise = vi.spyOn(h.ports.approvals, 'raise');
    let extended = false;
    h.ports.budgets.check = () =>
      rows().length && !extended
        ? { kind: 'ask', details: { rows: [], external: false, global: false } }
        : { kind: 'ok' };
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', model: 'model-a', turnId: turn.turnId, effort: null };
      if (!extended) {
        yield count(9);
        yield count(10, 1);
        yield { type: 'text.delta', blockId: 't', text: 'too late' };
      }
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
    };
    const id = h.send(h.conversationId, 'test').runId;
    const done = h.driver.start(id);
    await vi.waitFor(() => expect(['waiting_approval', 'held']).toContain(h.status(id)));
    expect(h.status(id)).toBe('waiting_approval');
    expect(h.turns).toHaveLength(1);
    expect(h.peer.interrupt).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'budget');
    expect(rows()).toMatchObject([{ input_tokens: 9 }, { input_tokens: 1 }]);
    expect(h.held.size).toBe(0);
    expect(h.release).toHaveBeenCalledBefore(raise);
    expect(raise).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'budget', runId: id }),
      expect.anything(),
    );
    extended = answer === 'extend';
    if (extended) h.core.transitions.apply(id, 'answered', 'local-desktop');
    else
      h.core.transitions.apply(id, 'budget_stop', 'local-desktop', { errorCode: 'limit.reached' });
    await done;
    expect(h.status(id)).toBe(extended ? 'completed' : 'cancelled');
    expect(h.turns).toHaveLength(extended ? 2 : 1);
  },
);

it('L21 §5.2: uses an explicit ACP call count and keeps a missing one unknown', async () => {
  h.state.acpAgent = h.agentId;
  const usage = {
    type: 'usage.reported' as const,
    usage: { inputTokens: 12 },
    modelSlug: 'model-a',
    reportSeq: 0,
    estimated: false,
    reportKind: 'per-call' as const,
  };
  await send({ ...usage, calls: 3 }, { ...usage, reportSeq: 1 });
  expect(rows()).toMatchObject([{ calls: 3 }, { calls: null }]);
});

it('R3082: compaction counts are not replaced by the no-usage fallback', async () => {
  const report = vi.fn();
  h.ctx.compactions = {
    busy: () => false,
    pause: vi.fn(),
    endRun: vi.fn(),
    prepareSwitch: async () => {},
    purge: vi.fn(),
    inherit: vi.fn(),
    runtimeCompleted: report,
  };
  const id = await send(
    { type: 'compaction.started', beforeTokens: 15 },
    { type: 'compaction.completed', afterTokens: 2 },
  );
  expect(report).toHaveBeenCalledWith(h.run(id).session_id, { beforeTokens: 15, afterTokens: 2 });
  expect(h.deps.runtimeReport).not.toHaveBeenCalled();
  expect(rows()).toMatchObject([{ estimated: 1, estimate_reason: 'no-usage' }]);
});

it('L04 §5.9: a reset that is further away than any plan has holds no run (R5756)', () => {
  const [now, day] = [Date.UTC(2026, 0, 1), 86_400_000];
  const held = (resetAt: number) =>
    cliFailure(new KodaError('provider.usage_limit', { params: { resetAt } }), now).resetAt;
  expect(held(now + 31 * day)).toBe(now + 31 * day);
  expect(held(now + 4_000 * day)).toBeNull();
});
