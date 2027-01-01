import { expect, it, vi, onTestFinished } from 'vitest';
import * as runtimeApi from '../../runtimes';
import { liveFixture } from '../../../../test/fixtures/m6-bridge';

it('L05 AC 27, 41: a real approval survives the decision deadline and closes only on a matching CLI result', async () => {
  const {
    rt,
    start,
    turn,
    t,
    peers: [p],
    answer,
    bridge,
  } = await liveFixture('codex', { execute: true });
  const h = await rt.start(start);
  await rt.send(h, turn);
  const params = {
    threadId: 'T',
    turnId: 'turn',
    itemId: 'command-1',
    command: 'printf local',
    cwd: start.cwd,
  };
  const req = { id: 55, method: 'item/commandExecution/requestApproval', params };
  p.emit(req);
  await t.waitForRun(turn.runId, 'waiting_approval');
  t.clock.advance(11_000);
  const approval = await answer();
  expect(approval.classes).toContain('execute');
  expect(approval.details.noSandbox).toBe(true);
  expect(approval.details.rows.map((row) => row.labelKey)).not.toContain('approval.flag.noSandbox');
  await vi.waitFor(() => expect(p.out).toContainEqual({ id: 55, result: { decision: 'accept' } }));
  const row = () =>
    t.db
      .prepare('select executor,status,args_json,provider_call_id from tool_calls where step_id=?')
      .get(approval.stepId);
  expect(row()).toMatchObject({
    executor: 'runtime',
    status: 'running',
    args_json: '{}',
    provider_call_id: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(
    t.db
      .prepare('select decision,approval_id from guardrail_decisions where step_id=?')
      .get(approval.stepId),
  ).toMatchObject({ decision: 'ask', approval_id: approval.id });
  p.emit({
    method: 'item/completed',
    params: {
      ...params,
      turnId: 'another',
      item: { type: 'commandExecution', id: params.itemId, status: 'completed' },
    },
  });
  expect(row()).toMatchObject({ status: 'running' });
  p.emit({
    method: 'item/completed',
    params: {
      ...params,
      item: { type: 'commandExecution', id: params.itemId, status: 'completed' },
    },
  });
  await vi.waitFor(() => expect(row()).toMatchObject({ status: 'done' }));
  expect(bridge.hasMediated(turn.runId, params.itemId)).toBe(true);
  bridge.releaseMediated({ ...turn });
  expect(bridge.hasMediated(turn.runId, params.itemId)).toBe(true);
  bridge.releaseMediated(turn);
  expect(bridge.hasMediated(turn.runId, params.itemId)).toBe(false);
});

it('L05 AC 41: grant revocation cancels the exact pending callback and rejects a late answer', async () => {
  const {
    rt,
    start,
    turn,
    k,
    t,
    peers: [p],
    active,
    pending,
  } = await liveFixture('codex', { execute: true });
  const h = await rt.start(start);
  await rt.send(h, turn);
  const params = {
    threadId: 'T',
    turnId: 'turn',
    itemId: 'command-1',
    command: 'printf local',
    cwd: start.cwd,
  };
  p.emit({ id: 50, method: 'item/commandExecution/requestApproval', params });
  await t.waitForRun(turn.runId, 'waiting_approval');
  const approval = await pending();
  if (!approval) throw new Error('Missing permission');
  active.mockReturnValue(false);
  k.db.write((tx) =>
    k.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]),
  );
  await vi.waitFor(() => expect(p.out).toContainEqual({ id: 50, result: { decision: 'decline' } }));
  expect(await pending()).toBeUndefined();
  await expect(
    t.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' }),
  ).rejects.toMatchObject({ code: 'approval.already_resolved' });
  expect(
    t.db.prepare('select status from tool_calls where step_id=?').get(approval.stepId),
  ).toMatchObject({ status: 'denied' });
});

it('L05 §5.6, L08 AC 15: Codex user input stays with its asking turn, including after local interruption', async () => {
  const {
    rt,
    start,
    turn,
    t,
    peers: [p],
    answerForm,
  } = await liveFixture();
  const h = await rt.start(start);
  await rt.send(h, turn);
  const request = {
    method: 'item/tool/requestUserInput',
    params: {
      threadId: 'T',
      turnId: 'turn',
      questions: [
        {
          id: 'choice',
          question: 'Pick a colour',
          options: [{ label: 'Blue' }, { label: 'Green' }],
        },
      ],
    },
  };
  p.emit({ ...request, id: 41 });
  await answerForm({ q0: 'Blue' });
  await vi.waitFor(() =>
    expect(p.out).toContainEqual({
      id: 41,
      result: { answers: { choice: { answers: ['Blue'] } } },
    }),
  );
  p.emit({ ...request, id: 42 });
  await t.waitForRun(turn.runId, 'waiting_input');
  await rt.interrupt(h, 'approval-expired');
  await vi.waitFor(() => expect(p.out).toContainEqual({ id: 42, result: { answers: {} } }));
  await vi.waitFor(() =>
    expect(
      t.db
        .prepare("select id from agent_inputs where state='pending' and run_id=?")
        .get(turn.runId),
    ).toBeUndefined(),
  );
});

it('L05 AC 22: a cross-session signal revokes the precise process once and drops stale callbacks', async () => {
  const {
    rt,
    start,
    turn,
    t,
    crossSession,
    peers: [peer],
  } = await liveFixture();
  const opened = vi.spyOn(runtimeApi, 'openRuntimeBridge');
  onTestFinished(() => opened.mockRestore());
  const h = await rt.start(start);
  const endpoint = opened.mock.calls[0]?.[0];
  opened.mockRestore();
  if (!endpoint) throw new Error('Missing endpoint');
  await rt.send(h, turn);
  expect(endpoint.active()?.pid).toBe(peer.proc.pid);
  const op = {
    tool: 'commandExecution',
    input: { command: 'printf local', cwd: start.cwd },
    pid: peer.proc.pid,
    callId: 'foreign',
  };
  const policy = endpoint.mediation;
  const signal = new AbortController().signal;
  expect(await policy.permission({ ...start }, turn, op, signal)).toBe(false);
  expect(await policy.permission(start, { ...turn }, op, signal)).toBe(false);
  expect(await policy.permission(start, turn, { ...op, pid: op.pid + 1 }, signal)).toBe(false);
  await expect(policy.clientTool(start, { ...turn }, op, signal)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  endpoint.rejected(2);
  endpoint.crossSession();
  endpoint.crossSession();
  expect(endpoint.active()).toBeNull();
  expect(crossSession).toHaveBeenCalledExactlyOnceWith(start, peer.proc.pid);
  expect(await policy.permission(start, turn, op, signal)).toBe(false);
  expect(
    t.db.prepare("select count(*) from events where name='runtime.bridge_rejected'").pluck().get(),
  ).toBe(1);
  expect(
    t.db.prepare('select step_id from tool_calls where run_id=?').get(turn.runId),
  ).toBeUndefined();
  await rt.dispose(h);
  endpoint.crossSession();
  expect(crossSession).toHaveBeenCalledOnce();
});
