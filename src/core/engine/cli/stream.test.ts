import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { canonicalJson, insertCall, setCallStatus, toolDigest } from '../../tools';
import { requireRun } from '../runs/rows';
import { fixture } from './testing';
let h: ReturnType<typeof fixture>;
beforeEach(() => {
  h = fixture(migratedTestDb());
});
afterEach(async () => {
  await h.close();
});
async function run(text = 'hello') {
  const { runId } = h.send(h.conversationId, text);
  await h.driver.start(runId);
  return runId;
}
const calls = () => h.db.conn.prepare('select * from tool_calls').all();
const request = {
  type: 'tool.requested' as const,
  callId: 'sensitive-id',
  tool: 'execute',
  input: { command: 'sensitive' },
  riskClasses: ['execute'],
};
it('L05 §3.2: normalizes deltas, redacts across chunks, deduplicates tool events and leaves external work in the runtime', async () => {
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    yield { type: 'reasoning.delta', text: 'internal', blockId: 'r' };
    yield { type: 'text.delta', text: 'one sens', blockId: 'text' };
    yield { type: 'text.delta', text: '\u001b[31mitive', blockId: 'text' };
    yield { type: 'text.delta', text: ' two sens\u001b', blockId: 'text' };
    yield { type: 'text.delta', text: '[31mitive', blockId: 'text' };
    yield { type: 'plan.updated', items: [{ label: 'check', status: 'pending' }] };
    yield {
      type: 'plan.updated',
      items: [
        { step: 'check sensitive', status: 'inProgress' },
        { content: 'done', status: 'completed' },
      ],
    };
    yield { type: 'plan.updated', items: [{ label: 'invalid plan', status: 'bogus' }] };
    yield request;
    yield { type: 'tool.started', callId: request.callId };
    yield { type: 'tool.output', callId: request.callId, chunk: 'sensitive' };
    yield { type: 'tool.finished', callId: request.callId, status: 'ok', resultRef: null };
    yield { type: 'tool.finished', callId: request.callId, status: 'ok', resultRef: null };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  const id = await run();
  expect(h.status(id)).toBe('completed');
  expect(calls()).toMatchObject([
    {
      status: 'done',
      executor: 'runtime',
      untrusted: 1,
      unknown_class: 1,
      result_preview: expect.stringContaining('[redacted]'),
    },
  ]);
  const stored = JSON.stringify([
    calls(),
    ...['messages', 'session_events', 'kernel_meta'].map((t) =>
      h.db.conn.prepare('select * from ' + t).all(),
    ),
  ]);
  expect(stored).not.toContain('sensitive');
  expect(stored).toContain('one [redacted] two [redacted]');
  expect(stored).toContain('check [redacted]');
  expect(stored).not.toContain('invalid plan');
  expect(h.ports.tools.runStep).not.toHaveBeenCalled();
});
it('R3081: a late permission owns the call even if item/started came first', async () => {
  let granted = false;
  h.deps.runtimes.hasMediated = () => granted;
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    yield request;
    yield { type: 'tool.started', callId: request.callId };
    granted = true;
    yield { type: 'tool.finished', callId: request.callId, status: 'denied', resultRef: null };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  expect(h.status(await run())).toBe('completed');
  expect(calls()).toEqual([]);
  expect(h.deps.runtimes.releaseMediated).toHaveBeenCalledWith(h.turns[0]);
  expect(
    h.db.conn
      .prepare("select count(*) from kernel_meta where key glob 'runtime.pending.*'")
      .pluck()
      .get(),
  ).toBe(0);
});
it('L08 AC 17: a call that the runtime asks about after its start keeps one row, with the step of the answer', async () => {
  const stepId = h.ids.next('stp');
  let granted = false;
  h.deps.runtimes.hasMediated = () => granted;
  const rows = () =>
    h.db.conn
      .prepare(
        "select c.value from messages m, json_each(m.blocks) b, json_each(b.value, '$.calls') c",
      )
      .pluck()
      .all()
      .map((row) => JSON.parse(String(row)) as object);
  const seen: object[][] = [];
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    yield request;
    yield { type: 'tool.started', callId: request.callId };
    granted = true;
    seen.push(rows());
    const { runId } = turn;
    const now = h.clock.now();
    h.db.write((tx) => {
      const log = h.driver.toolLog;
      insertCall(log, tx, {
        request: {
          stepId,
          runId,
          sessionId: requireRun(h.db, runId).session_id,
          agentId: h.agentId,
          toolName: 'write',
          providerCallId: toolDigest(canonicalJson([runId, request.callId])),
          args: {},
        },
        classes: ['write'],
        argsJson: '{}',
        argsDigest: toolDigest('{}'),
        unknownClass: false,
        target: null,
        viewKind: 'tool',
        now,
      });
      setCallStatus(log, tx, stepId, 'running', now);
      setCallStatus(log, tx, stepId, 'done', now);
    });
    yield { type: 'tool.finished', callId: request.callId, status: 'ok', resultRef: null };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  expect(h.status(await run())).toBe('completed');
  expect(seen).toMatchObject([[{ label: 'execute', status: 'running' }]]);
  expect(rows()).toMatchObject([{ id: stepId, label: 'write', status: 'done' }]);
});
it('L06 AC 41, 70: an interrupted runtime command gets an unknown card without replay and stays visible to the next turn', async () => {
  const normal = h.script.events;
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    yield request;
    yield { type: 'tool.started', callId: request.callId };
    h.core.commands.stop({ runId: turn.runId }, 'local-desktop');
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'interrupted' };
  };
  const id = await run();
  expect(h.status(id)).toBe('cancelled');
  expect(calls()).toMatchObject([{ status: 'unknown', executor: 'runtime' }]);
  expect(h.deps.toolApprovals.raise).toHaveBeenCalledWith(
    expect.objectContaining({ options: ['happened', 'skip'] }),
    expect.anything(),
  );
  h.script.events = normal;
  await run('next turn');
  expect(h.turns[1]?.message).toContain('do not repeat it');
  const row = h.db.conn
    .prepare('select session_id,step_id from tool_calls where run_id=?')
    .get(id) as { session_id: string; step_id: string };
  h.db.write((tx) => {
    tx.conn
      .prepare("update tool_calls set resolution='skip',status='skipped' where step_id=?")
      .run(row.step_id);
    h.ctx.log.append(tx, row.session_id, {
      type: 'tool.resolved',
      runId: id,
      stepId: row.step_id,
      principal: 'local-desktop',
      payload: { stepId: row.step_id, resolution: 'skip' },
    });
  });
  await run('following turn');
  expect(h.turns[2]?.message).toContain('confirmed this did not happen');
  await run('after notice');
  expect(h.turns[3]?.message).not.toContain('confirmed this did not happen');
});
it('L06 AC 67: a process exiting while blocked is interrupted, cancelled and resumed only once', async () => {
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.core.transitions.apply(turn.runId, 'approval_requested', 'system');
    h.exit([...h.held.keys()][0]!);
    yield { type: 'runtime.error', error: new KodaError('runtime.process_exited').toJSON() };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'error' };
  };
  const id = await run();
  expect(h.status(id)).toBe('queued');
  expect(h.deps.approvals.cancel).toHaveBeenCalledWith(
    { runId: id },
    'core_restart',
    expect.anything(),
  );
  h.core.scheduler.pass();
  await h.driver.start(id);
  expect(h.run(id)).toMatchObject({
    status: 'failed',
    error_code: 'runtime.process_exited',
    recovery_count: 1,
  });
  expect(h.turns).toHaveLength(2);
});
it('R3080: the exact process, object and waiting turn are required for a callback', async () => {
  const assertions = vi.fn();
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.core.transitions.apply(turn.runId, 'approval_requested', 'system');
    const start = h.starts[0]!;
    assertions(
      h.cli.active(start, turn, 101),
      h.cli.active({ ...start }, turn, 101),
      h.cli.active(start, { ...turn }, 101),
      h.cli.active(start, turn, 100),
    );
    h.cli.crossSession(start, 101);
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'interrupted' };
  };
  const id = await run();
  expect(assertions).toHaveBeenCalledWith(true, false, false, false);
  expect(h.run(id)).toMatchObject({
    status: 'held',
    hold_reason: 'runtime-unavailable',
    error_code: 'runtime.bridge_cross_session',
  });
  expect(h.db.conn.prepare('select state,external_id from runtime_sessions').get()).toEqual({
    state: 'lost',
    external_id: null,
  });
  expect(h.peer.interrupt).toHaveBeenCalledWith(expect.anything(), 'hold');
});

it('R3081: file and input notifications cannot create duplicate prompts or authoritative artifacts', async () => {
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    yield { type: 'input.requested', requestId: 'fake', schema: { title: 'raw prompt' } };
    yield { type: 'file.changed', path: 'raw path', diffRef: 'raw diff' };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  expect(h.status(await run())).toBe('completed');
  expect(h.db.conn.prepare('select id from agent_inputs').all()).toEqual([]);
  const events = h.db.conn.prepare('select payload from session_events').pluck().all();
  expect(JSON.stringify(events)).not.toMatch(/raw (prompt|path|diff)/);
  expect(h.afterTurn).toHaveBeenCalledOnce();
});

it.each(['provider.auth_failed' as const, 'provider.cli_signed_out' as const])(
  'L05 §5.4: an active CLI %s rejects the credential and holds until login is restored',
  async (code) => {
    const authorize = h.deps.authorize;
    h.deps.authorize = (input) => {
      if (!h.state.authorized) throw new KodaError('provider.cli_signed_out');
      return authorize(input);
    };
    h.ports.routing!.rejectCredential = vi.fn(() => {
      h.state.authorized = false;
    });
    const peer = h.script.events;
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      yield { type: 'runtime.error', error: new KodaError(code).toJSON() };
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'error' };
    };
    const id = await run();
    expect(h.ports.routing!.rejectCredential).toHaveBeenCalledWith(h.credentialId);
    expect(h.run(id)).toMatchObject({
      status: 'held',
      hold_reason: 'runtime-unavailable',
      error_code: code,
    });
    expect(h.core.scheduler.pass()).toEqual([]);
    expect(h.native).not.toHaveBeenCalled();
    h.state.authorized = true;
    h.script.events = peer;
    h.core.scheduler.pass();
    await h.driver.start(id);
    expect(h.run(id)).toMatchObject({ status: 'completed', error_code: null });
  },
);

it('L05 §5.4: a login that is found ended at the start keeps its reason when the turn closes', async () => {
  // Nobody may use the files of the turn any more, so its end is refused, too.
  h.afterTurn.mockRejectedValueOnce(new KodaError('guardrail.scope_race'));
  h.peer.start = () => Promise.reject(new KodaError('provider.cli_signed_out'));
  const id = await run();
  expect(h.afterTurn).toHaveBeenCalledOnce();
  expect(h.run(id)).toMatchObject({
    status: 'held',
    hold_reason: 'runtime-unavailable',
    error_code: 'provider.cli_signed_out',
  });
});
