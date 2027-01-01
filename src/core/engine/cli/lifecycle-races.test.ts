import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { fixture } from './testing';
import { cliScenario } from './session-fixture';

let h: ReturnType<typeof fixture>;
const { session, run } = cliScenario(
  () => fixture(migratedTestDb()),
  (state) => {
    h = state;
  },
);

it('L07 AC 20: waits for compact confirmation from the exact session and pid, and rejects an abandoned wait', async () => {
  const id = await run();
  const start = h.starts[0]!;
  const sessionId = String(h.run(id).session_id);
  expect(h.cli.supports('codex', sessionId)).toBe(true);
  expect(h.cli.supports('codex', 'other')).toBe(false);
  const signal = new AbortController();
  const confirmed = vi.fn();
  const compact = h.cli.compact(sessionId, signal.signal).then(confirmed);
  expect(h.peer.compact).toHaveBeenCalledOnce();
  h.cli.compacted({ ...start }, 101, { type: 'compaction.completed', afterTokens: 100 });
  h.cli.compacted(start, 103, { type: 'compaction.completed', afterTokens: 1 });
  await Promise.resolve();
  expect(confirmed).not.toHaveBeenCalled();
  h.cli.compacted(start, 101, { type: 'compaction.completed', beforeTokens: 24, afterTokens: 6 });
  await compact;
  expect(confirmed).toHaveBeenCalledWith(expect.objectContaining({ afterTokens: 6 }));
  const abandoned = h.cli.compact(sessionId, signal.signal);
  signal.abort();
  await expect(abandoned).rejects.toMatchObject({ code: 'context.cancelled' });
  expect(h.cli.supports('codex', sessionId)).toBe(false);
  h.cli.compacted(start, 101, { type: 'compaction.completed', afterTokens: 1 });
  expect(confirmed).toHaveBeenCalledOnce();
});
it.each(['native' as const, 'queue' as const])(
  'L06 AC 6, 7: %s steering targets exactly the active handle',
  async (mode) => {
    h.caps.steer = mode;
    const observed = vi.fn();
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      yield { type: 'text.delta', blockId: 'block', text: 'first' };
      observed(
        h.send(h.conversationId, 'change', 'local-desktop', { delivery: 'steer' }).disposition,
      );
      await Promise.resolve();
      await Promise.resolve();
      yield { type: 'text.delta', blockId: 'next', text: 'next' };
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
    };
    const id = await run();
    expect(h.status(id)).toBe('completed');
    expect(observed).toHaveBeenCalledWith(mode === 'native' ? 'steered' : 'queued_no_steer');
    if (mode === 'native')
      expect(h.peer.steer).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ message: 'change' }),
      );
    else expect(h.peer.steer).not.toHaveBeenCalled();
  },
);
it('R3080: policy can change while the lease materializes, before the provider receives a byte', async () => {
  h.beforeTurn.mockImplementation(async () => {
    h.state.authorized = false;
  });
  const id = await run();
  expect(h.run(id)).toMatchObject({ status: 'held', hold_reason: 'runtime-unavailable' });
  expect(h.starts).toHaveLength(0);
  expect(h.afterTurn).toHaveBeenCalledWith(id);
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.core.scheduler.pass()).toEqual([]);
});
it('L07 AC 30: a failed turn negotiation does not advance the channel transcript watermark', async () => {
  h.peer.send = async () => {
    throw new KodaError('runtime.protocol_error');
  };
  const channel = h.channel(h.agentId);
  const id = await run('before start', channel);
  expect(h.status(id)).toBe('failed');
  expect(session()).toMatchObject({ last_seen_seq: 0 });
  // L06 §5.11: a run of a program that failed says why, as one of Koda's own.
  const blocks = h.db.conn
    .prepare("select blocks from messages where run_id = ? and author_kind = 'agent'")
    .pluck()
    .all(id) as string[];
  expect(blocks.map((row) => JSON.parse(row) as unknown)).toMatchObject([
    [{ type: 'error', code: 'runtime.protocol_error' }],
  ]);
});

it('L05 AC 38: revocation interrupts the current full-access turn and discards late output', async () => {
  h.agents.get(h.agentId)!.permissionMode = 'full-access';
  const authorize = h.deps.authorize;
  h.deps.authorize = (input) => ({ ...authorize(input), mediation: 'none' });
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.state.cap = 'plan';
    h.cli.revoked('codex', 'local');
    yield { type: 'text.delta', blockId: 'msg', text: 'after revocation' };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'interrupted' };
  };
  const id = await run();
  expect(h.peer.interrupt).toHaveBeenCalledWith(expect.anything(), 'hold');
  expect(h.run(id)).toMatchObject({ status: 'held', hold_reason: 'runtime-unavailable' });
  expect(session()).toMatchObject({ permission_mode: 'plan', full_access_ack_id: null });
  expect(
    h.db.conn.prepare("select 1 from messages where text like '%after revocation%'").get(),
  ).toBeUndefined();
});

it('L05 AC 25: closing while start returns a handle pairs the exit and releases the lease', async () => {
  const original = h.peer.start;
  const exited = vi.fn();
  h.domainBus.on('runtime.process_exited', exited);
  let runId = '';
  h.peer.start = async (start) => {
    const handle = await original(start);
    h.core.transitions.apply(runId, 'pause', 'system');
    h.cli.endSession(start.sessionId);
    return handle;
  };
  runId = h.send(h.conversationId, 'begin').runId;
  await h.driver.start(runId);
  expect(h.status(runId)).toBe('paused');
  expect(h.turns).toEqual([]);
  expect(exited).toHaveBeenCalledOnce();
  expect(h.held.size).toBe(0);
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.afterTurn).toHaveBeenCalledOnce();
});

it('L05 §4.4: revocation narrows a mediated turn before its next callback', async () => {
  h.agents.get(h.agentId)!.permissionMode = 'full-access';
  const observed = vi.fn();
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.state.cap = 'ask';
    h.cli.revoked('codex', 'local');
    observed(h.run(turn.runId).permission_mode, h.cli.active(h.starts[0]!, turn, 101));
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  expect(h.status(await run())).toBe('completed');
  expect(observed).toHaveBeenCalledWith('ask', true);
  expect(h.peer.interrupt).not.toHaveBeenCalled();
  expect(session()).toMatchObject({ permission_mode: 'ask', full_access_ack_id: null });
  expect(h.held.size).toBe(0);
});
