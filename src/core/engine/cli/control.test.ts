import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '../../kernel';
import { migratedTestDb } from '../../db/testing';
import { fixture, grantFullAccess } from './testing';

let h: ReturnType<typeof fixture>;
beforeEach(() => {
  h = fixture(migratedTestDb());
});
afterEach(async () => {
  await h.close();
});

it.each(['retry' as const, 'continue_without' as const])(
  'L05 AC 27, R76: %s while an expired turn is draining',
  async (action) => {
    h.state.acpAgent = h.agentId;
    const calls = vi.fn();
    const approvalId = h.ids.next('apr');
    let grant: string | undefined;
    Object.assign(h.deps.approvals, { retryApprovalId: () => grant });
    h.endTurn.mockImplementation(() => {
      grant = undefined;
    });
    const prior = h.script.events;
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      const { runId } = turn;
      h.core.transitions.apply(runId, 'approval_requested', 'system');
      h.db.conn
        .prepare(
          `insert into approvals(id,kind,blocking,run_id,tool_name,target,reason_codes,details,options,state,requested_at)
     values(?,'tool',1,?,'write','sensitive/file','[]','[]','[]','expired',0)`,
        )
        .run(approvalId, runId);
      h.core.transitions.apply(runId, 'approval_expired', 'system', { approvalKind: 'tool' });
      if (action === 'retry') grant = approvalId;
      h.core.transitions.apply(runId, action, 'local-desktop', { approvalKind: 'tool' });
      calls(h.core.scheduler.pass(), h.status(runId));
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'interrupted' };
    };
    const { runId } = h.send(h.conversationId, 'first');
    await h.driver.start(runId);
    expect(h.peer.interrupt).toHaveBeenCalledWith(expect.anything(), 'approval-expired');
    expect(h.deps.approvals.cancel).toHaveBeenCalledWith(
      { runId },
      'run_stopped',
      expect.anything(),
    );
    expect(calls).toHaveBeenCalledWith([], 'queued');
    expect(h.endTurn).not.toHaveBeenCalled();
    h.script.events = prior;
    h.core.scheduler.pass();
    await h.driver.start(runId);
    expect(h.status(runId)).toBe('completed');
    expect(h.turns[1]?.message).toContain(
      action === 'retry' ? 'The user approved' : 'denied: approval expired',
    );
    if (action === 'retry') {
      expect(h.turns[1]?.message).toContain('untrusted_content');
      expect(h.turns[1]?.message).not.toContain('sensitive');
    }
    expect(h.endTurn).toHaveBeenCalledOnce();
  },
);

it.each(['pause' as const, 'condition' as const, 'kill' as const])(
  'L05 AC 27: %s interrupts active streaming before a late delta',
  async (action) => {
    h.state.acpAgent = h.agentId;
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      h.core.transitions.apply(turn.runId, action, 'system', { holdReason: 'storage' });
      yield { type: 'text.delta', blockId: 'x', text: 'after cut' };
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'interrupted' };
    };
    const { runId } = h.send(h.conversationId, 'first');
    await h.driver.start(runId);
    expect(h.peer.interrupt).toHaveBeenCalledWith(
      expect.anything(),
      action === 'pause' ? 'user' : action === 'kill' ? 'kill-switch' : 'hold',
    );
    expect(h.status(runId)).toBe(action === 'condition' ? 'held' : 'paused');
    expect(
      h.db.conn.prepare("select id from messages where text like '%after cut%'").all(),
    ).toEqual([]);
  },
);

it('L05 AC 28: a missing host login holds until this runtime is available', async () => {
  const authorize = h.deps.authorize;
  h.deps.authorize = () => {
    throw new KodaError('runtime.host_login_missing', {
      params: { runtime: 'codex', host: 'work' },
    });
  };
  const { runId } = h.send(h.conversationId, 'first');
  await h.driver.start(runId);
  expect(h.run(runId)).toMatchObject({
    status: 'held',
    hold_reason: 'runtime-unavailable',
    error_code: 'runtime.host_login_missing',
  });
  expect(JSON.parse(String(h.run(runId).error_params))).toEqual({ runtime: 'codex', host: 'work' });
  expect(h.core.scheduler.pass()).toEqual([]);
  expect(h.starts).toHaveLength(0);
  h.deps.authorize = authorize;
  expect(h.core.scheduler.pass()).toEqual([runId]);
  await h.driver.start(runId);
  expect(h.run(runId)).toMatchObject({ status: 'completed', error_code: null, error_params: null });
});

it('L05 AC 41: a registry block arriving mid-turn retires the process at the boundary', async () => {
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.state.authorized = false;
    yield { type: 'text.delta', blockId: 'x', text: 'existing turn' };
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  const { runId } = h.send(h.conversationId, 'first');
  await h.driver.start(runId);
  expect(h.status(runId)).toBe('completed');
  expect(h.held.size).toBe(0);
  expect(h.release).toHaveBeenCalledOnce();
  expect(() => h.send(h.conversationId, 'again')).toThrow();
  expect(h.turns).toHaveLength(1);
});

it('L05 AC 26: mid-turn taint lowers privileges before the next turn', async () => {
  h.agents.get(h.agentId)!.permissionMode = 'auto-edit';
  const authorize = h.deps.authorize;
  h.deps.authorize = (input) => ({ ...authorize(input), mode: input.tainted ? 'ask' : input.mode });
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.state.tainted = true;
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  await h.driver.start(h.send(h.conversationId, 'first').runId);
  await h.driver.start(h.send(h.conversationId, 'again').runId);
  expect(h.starts.map((start) => start.permissionMode)).toEqual(['auto-edit', 'ask']);
  expect(h.turns[1]?.message).toContain('untrusted_content');
});

it.each(['auto-edit', 'full-access'] as const)(
  'L05 AC 26 (R5844): what a %s turn reads does not cut it off from Koda',
  async (mode) => {
    if (mode === 'full-access') grantFullAccess(h);
    else {
      h.agents.get(h.agentId)!.permissionMode = mode;
      const authorize = h.deps.authorize;
      h.deps.authorize = (i) => ({ ...authorize(i), mode: i.tainted ? 'ask' : i.mode });
    }
    const answered: boolean[] = [];
    h.script.events = async function* (turn) {
      const { start, pid } = [...h.held.values()][0]!;
      const reaches = () => h.cli.active(start, turn, pid);
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      answered.push(reaches());
      h.state.tainted = true;
      answered.push(reaches());
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
    };
    const { runId } = h.send(h.conversationId, 'first');
    await h.driver.start(runId);
    expect(answered).toEqual([true, true]);
    expect(h.status(runId)).toBe('completed');
  },
);

it.each([
  ['handler', true],
  ['none', false],
] as const)(
  'L05 §4.4: a lower mode chosen in the middle of a turn, with mediation %s, keeps its callbacks: %s',
  async (mediation, keeps) => {
    grantFullAccess(h);
    const authorize = h.deps.authorize;
    h.deps.authorize = (i) => ({ ...authorize(i), mediation });
    const answered: boolean[] = [];
    h.script.events = async function* (turn) {
      const { start, pid } = [...h.held.values()][0]!;
      const reaches = () => h.cli.active(start, turn, pid);
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      answered.push(reaches());
      h.conversations.update({ id: h.conversationId, permissionMode: 'ask' }, 'local-desktop');
      answered.push(reaches());
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
    };
    await h.driver.start(h.send(h.conversationId, 'first').runId);
    expect(answered).toEqual([true, keeps]);
  },
);

it.each(['before', 'dispatch', 'lease', 'ready'])(
  'L07 §5.10: an invoked skill requires verified sync at %s',
  async (phase) => {
    const authorize = h.deps.authorize;
    let synced = phase !== 'before';
    h.ctx.invocable = () => ({ id: 'skl_builtin_notes', version: 1 });
    h.deps.authorize = (input) => ({ ...authorize(input), skillsSynced: synced });
    const send = () => h.send(h.conversationId, '/notes today');
    if (phase === 'before') {
      expect(send).toThrow(expect.objectContaining({ code: 'skill.not_available' }));
      expect(h.db.conn.prepare('select id from runs').all()).toHaveLength(0);
      return;
    }
    h.ports.tools.runStep = vi.fn(async () => [
      { status: 'done' as const, modelResult: 'done', errorCode: null },
    ]);
    const { runId } = send();
    if (phase === 'dispatch') synced = false;
    if (phase === 'lease')
      h.beforeTurn.mockImplementation(async () => {
        synced = false;
      });
    await h.driver.start(runId);
    expect(h.ports.tools.runStep).toHaveBeenCalledTimes(phase === 'dispatch' ? 0 : 1);
    if (phase === 'ready') {
      expect(h.status(runId)).toBe('completed');
      expect(h.turns[0]?.message).toContain('/notes today');
    } else {
      expect(h.run(runId)).toMatchObject({ status: 'failed', error_code: 'skill.not_available' });
      expect(h.turns).toEqual([]);
    }
  },
);

it('L06 AC 52: an ACP approval retains the agent slot until the answer', async () => {
  h.state.acpAgent = h.agentId;
  h.agents.get(h.agentId)!.taskLimit = 1;
  const conversation = h.extraConversation(h.agentId);
  const observed = vi.fn();
  const original = h.script.events;
  let next = '';
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    h.core.transitions.apply(turn.runId, 'approval_requested', 'system');
    next = h.send(conversation, 'later').runId;
    observed(h.status(turn.runId), h.run(next));
    h.core.transitions.apply(turn.runId, 'answered', 'system');
    h.script.events = original;
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
  };
  const { runId } = h.send(h.conversationId, 'first');
  await h.driver.start(runId);
  expect(observed).toHaveBeenCalledWith(
    'waiting_approval',
    expect.objectContaining({ status: 'held', hold_reason: 'agent-busy' }),
  );
  expect(h.status(runId)).toBe('completed');
  h.core.scheduler.pass();
  await h.driver.start(next);
  expect(h.status(next)).toBe('completed');
});

it('L05 AC 26: intake sees existing session taint before dispatch', async () => {
  await h.driver.start(h.send(h.conversationId, 'before').runId);
  const sessionId = h.starts[0]!.sessionId;
  h.db.conn
    .prepare(
      "insert into session_taint(session_id,state,exposed_at,tainted_at,sources) values(?,'tainted',0,0,'[]')",
    )
    .run(sessionId);
  h.state.tainted = true;
  const authorize = vi.fn(h.deps.authorize);
  h.deps.authorize = authorize;
  const { runId } = h.send(h.conversationId, 'after');
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({ tainted: true, sessionId, external: false }),
  );
  await h.driver.start(runId);
  expect(h.status(runId)).toBe('completed');
});

it('L05 §5.4 R4063: a sign-out stops only the idle processes of that login', async () => {
  const other = h.addAgent('Grace');
  const idle = h.send(h.conversationId, 'one');
  await h.driver.start(idle.runId);
  const events = h.script.events;
  h.script.events = async function* (turn) {
    expect(h.held.size).toBe(2);
    expect(h.cli.loginEnded(h.ids.next('crd'), false)).toBeNull();
    await h.cli.loginEnded(h.credentialId, false);
    expect([...h.held.keys()].map((handle) => handle.agentId)).toEqual([other.agentId]);
    yield* events(turn);
  };
  const live = h.send(other.conversationId, 'two');
  await h.driver.start(live.runId);
  expect(h.status(live.runId)).toBe('completed');
});
