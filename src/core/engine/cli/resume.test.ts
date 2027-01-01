import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { fixture, grantFullAccess } from './testing';

let h: ReturnType<typeof fixture>;
beforeEach(() => {
  h = fixture(migratedTestDb());
});
afterEach(async () => {
  await h.close();
});

function binding() {
  return h.db.conn
    .prepare(
      'select state,external_id,resumable,permission_mode,full_access_ack_id from runtime_sessions',
    )
    .get();
}
async function run(text: string) {
  const { runId } = h.send(h.conversationId, text);
  await h.driver.start(runId);
  return h.run(runId);
}

it.each([false, true])(
  'R3762: a rejected warm resume disables reattachment before journal cleanup (fails: %s)',
  async (cleanupFailure) => {
    const ack = grantFullAccess(h);
    await run('first');
    expect(binding()).toMatchObject({
      permission_mode: 'full-access',
      full_access_ack_id: ack,
      resumable: 1,
    });
    const [handle] = h.held.keys();
    h.exit(handle!);
    h.peer.resume = vi.fn(async () => {
      throw new KodaError('runtime.blocked_by_policy');
    });
    const observed = vi.fn();
    let next = '';
    h.afterTurn.mockImplementationOnce(async () => {
      next = h.send(h.conversationId, 'after failure').runId;
      observed(binding(), h.status(next));
      if (cleanupFailure) throw new KodaError('guardrail.denied');
    });
    const rejected = await run('resume');
    expect(observed).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'idle',
        external_id: handle!.externalId,
        permission_mode: 'plan',
        full_access_ack_id: null,
        resumable: 0,
      }),
      'queued',
    );
    expect(rejected).toMatchObject({
      status: 'failed',
      error_code: cleanupFailure ? 'guardrail.denied' : 'runtime.blocked_by_policy',
    });
    expect(binding()).toMatchObject({
      state: 'lost',
      external_id: null,
      permission_mode: 'plan',
      full_access_ack_id: null,
      resumable: 0,
    });
    expect(h.held.size).toBe(0);
    expect(h.release).toHaveBeenCalledTimes(2);
    expect(h.turns).toHaveLength(1);
    expect(h.core.scheduler.pass()).toEqual([]);
    expect(h.status(next)).toBe('queued');
    h.service.continueQueue(h.conversationId, 'local-desktop');
    h.core.scheduler.pass();
    await h.driver.start(next);
    expect(h.status(next)).toBe('completed');
    expect(h.run(next).session_id).not.toBe(rejected.session_id);
    expect(h.peer.resume).toHaveBeenCalledOnce();
    expect(h.starts).toHaveLength(2);
    expect(h.starts[1]?.resumeExternalId).toBeUndefined();
    expect(h.native).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  'R3762: an interrupted retirement refuses the stored thread at boot (skip handoff: %s)',
  async (direct) => {
    const first = await run('first');
    await h.cli.close();
    expect(binding()).toMatchObject({ state: 'idle', external_id: 'thread-100', resumable: 1 });
    h.db.conn.prepare("update runtime_sessions set resumable=0,permission_mode='plan'").run();
    h.cli.recover();
    if (direct) h.cli.boundary = async (request) => request;
    const next = await run('after recovery');
    if (direct) {
      expect(next).toMatchObject({
        status: 'held',
        hold_reason: 'runtime-unavailable',
        error_code: 'runtime.blocked_by_policy',
      });
      expect(h.starts).toHaveLength(1);
      expect(binding()).toMatchObject({ resumable: 0, permission_mode: 'plan' });
    } else {
      expect(next.status).toBe('completed');
      expect(next.session_id).not.toBe(first.session_id);
      expect(h.starts).toHaveLength(2);
      expect(h.starts[1]?.resumeExternalId).toBeUndefined();
    }
    expect(h.native).not.toHaveBeenCalled();
  },
);

it.each([
  ['thread-100', 'live', 1],
  ['thread-100', 'idle', 1],
  ['thread-100', 'idle', 0],
  ['replacement', 'idle', 0],
] as const)(
  'R3762: late cleanup preserves a replacement binding (%s, %s, resumable %d)',
  async (externalId, state, resumable) => {
    await run('initial');
    h.exit([...h.held.keys()][0]!);
    h.peer.resume = async () => {
      throw new KodaError('runtime.blocked_by_policy');
    };
    h.afterTurn.mockImplementationOnce(async () => {
      h.db.conn
        .prepare(
          `update runtime_sessions
        set state=?,external_id=?,permission_mode='ask',resumable=?`,
        )
        .run(state, externalId, resumable);
      throw new KodaError('guardrail.scope_race');
    });
    expect(await run('resumed')).toMatchObject({
      status: 'failed',
      error_code: 'guardrail.scope_race',
    });
    expect(binding()).toEqual({
      external_id: externalId,
      state,
      permission_mode: 'ask',
      resumable,
      full_access_ack_id: null,
    });
  },
);

it.each(['before-id', 'live-without-id', 'nonresumable'])(
  'R3762: a process that exits without a usable resume handle keeps its pin for cleanup (%s)',
  async (stage) => {
    const observed = vi.fn();
    if (stage === 'nonresumable') h.caps.resume = false;
    else
      h.peer.start = async (start) => {
        const handle = { sessionId: start.sessionId, agentId: start.agentId, externalId: null };
        const pid = 101;
        h.held.set(handle, { start, pid });
        h.cli.lifecycle(start, { type: 'started', pid, externalId: null });
        if (stage === 'before-id') h.exit(handle);
        return handle;
      };
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      h.exit([...h.held.keys()][0]!);
      yield { type: 'runtime.error', error: new KodaError('runtime.process_exited').toJSON() };
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'error' };
    };
    h.afterTurn.mockImplementationOnce(async () => {
      observed(binding());
    });
    expect(await run('no resume')).toMatchObject({
      status: 'failed',
      error_code: stage === 'before-id' ? 'runtime.bridge_cross_session' : 'runtime.process_exited',
      recovery_count: 0,
    });
    expect(observed).toHaveBeenCalledWith({
      external_id: stage === 'nonresumable' ? 'thread-100' : null,
      state: 'idle',
      permission_mode: 'plan',
      resumable: 0,
      full_access_ack_id: null,
    });
    expect(binding()).toMatchObject({ external_id: null, state: 'lost', resumable: 0 });
    expect(h.turns).toHaveLength(stage === 'before-id' ? 0 : 1);
    expect(h.held.size).toBe(0);
    expect(h.release).toHaveBeenCalledOnce();
  },
);
