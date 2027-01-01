import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Approvals } from '../../guardrails';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createCallApprovals, type UnknownResolver as UnknownResolverOf } from './call-approvals';

/** The call side of approvals (L06 row 13) over S's real engine core (temp database). */

let h: EngineHarness;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
});
afterEach(() => h.close());

function waitingCall(runId: string): string {
  const stepId = h.ids.next('stp');
  const run = h.run(runId) as { session_id: string; agent_id: string };
  h.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
         values (?, ?, ?, 0, 'tool', 'denied', 0)`,
      )
      .run(stepId, runId, run.session_id);
    tx.conn
      .prepare(
        `insert into tool_calls (step_id, run_id, session_id, agent_id, executor, tool_name,
           args_json, args_digest, classes, unknown_class, status, view_kind, requested_at)
         values (?, ?, ?, ?, 'koda', 'write_file', '{}', ?, '["write"]', 0, 'denied', 'tool', 0)`,
      )
      .run(stepId, runId, run.session_id, run.agent_id, '0'.repeat(64));
  });
  return stepId;
}

describe('call approvals: Retry grants (adv-m3 engine #1)', () => {
  it('an allow settled in a transaction that rolls back grants nothing; a committed one grants once', () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'write it');
    const stepId = waitingCall(runId);
    const calls = createCallApprovals({
      ctx: h.ctx,
      transitions: h.core.transitions,
      approvals: {} as Approvals,
      decide: () => ({ decision: 'ask', reasonCodes: [] }) as never,
      unknown: () => ({
        replayArgs: () => ({ kind: 'ok', args: {} }),
        resolveUnknown: () => undefined,
        runAgain: () => Promise.resolve(undefined),
      }),
    });
    expect(() =>
      h.db.write((tx) => {
        calls.calls.settle(stepId, { kind: 'allow' }, tx);
        throw new Error('answer rolled back');
      }),
    ).toThrow('answer rolled back');
    expect(calls.takeGrants(runId)).toEqual([]);
    h.db.write((tx) => calls.calls.settle(stepId, { kind: 'allow' }, tx));
    const granted = calls.takeGrants(runId);
    expect(granted).toHaveLength(1);
    expect(granted[0]?.toolName).toBe('write_file');
    expect(calls.takeGrants(runId)).toEqual([]);
  });

  it('adv-m3 engine #10: `run_again` runs under its run`s controller: a stop cuts it and the drain waits for it', async () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'send it');
    const stepId = waitingCall(runId);
    let seen: AbortSignal | undefined;
    let finish: (() => void) | undefined;
    const calls = createCallApprovals({
      ctx: h.ctx,
      transitions: h.core.transitions,
      approvals: {} as Approvals,
      decide: () => ({ decision: 'ask', reasonCodes: [] }) as never,
      unknown: () => ({
        replayArgs: () => ({ kind: 'ok', args: {} }),
        resolveUnknown: () => undefined,
        runAgain: (_call, signal) => {
          seen = signal;
          return new Promise((resolve) => {
            finish = () => resolve(undefined);
            signal.addEventListener('abort', () => resolve(undefined));
          });
        },
      }),
    });
    h.db.write((tx) => calls.calls.resolveUnknown(stepId, 'run_again', tx));
    expect(seen?.aborted).toBe(false);
    let drained = false;
    void calls.drained().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    calls.abort(runId, 'stop');
    expect(seen?.aborted).toBe(true);
    expect(seen?.reason).toBe('stop');
    await calls.settled(runId);
    await new Promise((r) => setImmediate(r));
    expect(drained).toBe(true);
    finish?.();
  });

  it('a Retry decides again with the facts the pipeline prepared for the call (guardrails fixer)', () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'write it');
    const stepId = waitingCall(runId);
    const seen: unknown[] = [];
    const calls = createCallApprovals({
      ctx: h.ctx,
      transitions: h.core.transitions,
      approvals: {} as Approvals,
      decide: (input) => {
        seen.push(input.facts);
        return { decision: 'ask', reasonCodes: [] } as never;
      },
      unknown: () => ({
        replayArgs: () => ({ kind: 'ok', args: {} }),
        resolveUnknown: () => undefined,
        runAgain: () => Promise.resolve(undefined),
      }),
    });
    const facts = { fileTool: true, paths: [{ path: '/out/a.md', access: 'write' as const }] };
    calls.decide({
      runId,
      stepId,
      agentId: 'agt_x',
      sessionId: 'ses_x',
      toolName: 'write_file',
      classes: ['write'],
      argsDigest: '0'.repeat(64),
      args: {},
      facts,
    });
    calls.calls.decideAgain(stepId);
    expect(seen).toEqual([facts, facts]);
  });
});

describe('call approvals: replay uses the exact args (adv-m3 round 2 tools N7)', () => {
  const EXACT = { path: '/out/a.md', content: 'Authorization: Bearer abcdefghijklmnop' };

  function withReplay(replay: () => ReturnType<NonNullable<UnknownResolverOf['replayArgs']>>) {
    const ran: unknown[] = [];
    const seen: unknown[] = [];
    const calls = createCallApprovals({
      ctx: h.ctx,
      transitions: h.core.transitions,
      approvals: {} as Approvals,
      decide: (input) => {
        seen.push(input.args);
        return { decision: 'deny', reasonCodes: ['not_exposed'] } as never;
      },
      unknown: () => ({
        resolveUnknown: () => undefined,
        runAgain: (call) => {
          ran.push(call);
          return Promise.resolve(undefined);
        },
        replayArgs: replay,
      }),
    });
    return { calls, ran, seen };
  }

  it('N1: after restart, retry and run_again both use the verified input', async () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'write it');
    const stepId = waitingCall(runId);
    const { calls, seen, ran } = withReplay(() => ({ kind: 'ok', args: EXACT }));
    calls.calls.decideAgain(stepId);
    h.db.write((tx) => calls.calls.resolveUnknown(stepId, 'run_again', tx));
    await calls.settled(runId);
    expect(seen).toEqual([EXACT]);
    expect(ran).toEqual([expect.objectContaining({ args: EXACT })]);
  });

  it('N1: a one-use Retry grant cannot override a new denial', () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'write it');
    const stepId = waitingCall(runId);
    const { calls } = withReplay(() => ({ kind: 'ok', args: EXACT }));
    h.db.write((tx) => calls.calls.settle(stepId, { kind: 'allow' }, tx));
    const [request] = calls.takeGrants(runId);
    if (!request) throw new Error('missing grant');
    const decision = calls.decide({
      ...request,
      args: EXACT,
      argsDigest: '0'.repeat(64),
      classes: ['write'],
    });
    expect(decision.decision).toBe('deny');
  });

  it('a Retry grant runs the exact args, not the stored copy', () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'write it');
    const stepId = waitingCall(runId);
    const { calls } = withReplay(() => ({ kind: 'ok', args: EXACT }));
    h.db.write((tx) => calls.calls.settle(stepId, { kind: 'allow' }, tx));
    expect(calls.takeGrants(runId)[0]?.args).toEqual(EXACT);
  });

  it('Retry and run_again are refused with the catalogued code when the args cannot be read', () => {
    const { conversationId } = h.addAgent('Ada');
    const { runId } = h.send(conversationId, 'write it');
    const stepId = waitingCall(runId);
    const { calls, ran, seen } = withReplay(() => ({ kind: 'unavailable', code: 'vault.locked' }));
    expect(() => calls.calls.decideAgain(stepId)).toThrow(
      expect.objectContaining({ code: 'vault.locked' }),
    );
    expect(seen).toEqual([]);
    expect(() => h.db.write((tx) => calls.calls.settle(stepId, { kind: 'allow' }, tx))).toThrow(
      expect.objectContaining({ code: 'vault.locked' }),
    );
    expect(calls.takeGrants(runId)).toEqual([]);
    expect(() => h.db.write((tx) => calls.calls.resolveUnknown(stepId, 'run_again', tx))).toThrow(
      expect.objectContaining({ code: 'vault.locked' }),
    );
    expect(ran).toEqual([]);
    // "It happened" and "skip" never need the args.
    expect(() =>
      h.db.write((tx) => calls.calls.resolveUnknown(stepId, 'happened', tx)),
    ).not.toThrow();
  });
});

it('L06 AC 41: a released runtime permission cannot turn into a replay on a late answer', () => {
  const { conversationId } = h.addAgent('Ada');
  const { runId } = h.send(conversationId, 'write it');
  const stepId = waitingCall(runId);
  h.db.write(({ conn }) =>
    conn.prepare("update tool_calls set executor='runtime' where step_id=?").run(stepId),
  );
  let reads = 0;
  const calls = createCallApprovals({
    ctx: h.ctx,
    transitions: h.core.transitions,
    approvals: {} as Approvals,
    decide: () => ({ decision: 'ask', reasonCodes: [] }) as never,
    unknown: () => ({
      replayArgs: () => {
        reads++;
        return { kind: 'ok', args: {} };
      },
      resolveUnknown: () => undefined,
      runAgain: () => Promise.reject(new Error('must never replay')),
    }),
  });
  h.db.write((tx) => calls.calls.settle(stepId, { kind: 'allow' }, tx));
  expect(calls.takeGrants(runId)).toEqual([]);
  expect(() =>
    h.db.write((tx) => calls.calls.resolveUnknown(stepId, 'run_again', tx)),
  ).toThrowError(expect.objectContaining({ code: 'approval.invalid_answer' }));
  expect(reads).toBe(0);
});

it('L06 AC 52: two concurrent CLI approvals keep one wait until both are answered', () => {
  const { conversationId } = h.addAgent('Ada');
  const { runId } = h.send(conversationId, 'test');
  const apply = (event: 'approval_requested' | 'answered') =>
    h.core.transitions.apply(runId, event, 'system');
  h.db.write((tx) => {
    tx.conn.prepare("update runs set runtime='acp' where id=?").run(runId);
    for (let i = 0; i < 2; i++)
      tx.conn
        .prepare(
          "insert into approvals(id,kind,blocking,run_id,reason_codes,details,options,requested_at) values(?,'tool',1,?,'[]','[]','[]',0)",
        )
        .run(h.ids.next('apr'), runId);
  });
  expect(apply('approval_requested').to).toBe('waiting_approval');
  expect(apply('approval_requested').to).toBe('waiting_approval');
  const answer = () =>
    h.db.write((tx) =>
      tx.conn
        .prepare(
          "update approvals set state='answered',answer='deny' where rowid=(select min(rowid) from approvals where state='pending')",
        )
        .run(),
    );
  answer();
  expect(apply('answered').to).toBe('waiting_approval');
  answer();
  expect(apply('answered').to).toBe('running');
});
