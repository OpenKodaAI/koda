import { existsSync, readdirSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { roleFixture } from './m6-role-call-fixture';
import { LOCAL_PRV } from './testing-directory';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});

function setup() {
  const t = migratedTestDb();
  cleanups.push(() => t.close());
  const h = roleFixture(t, seedToolRun(t));
  cleanups.push(h.close);
  const net = vi.spyOn(h.deps.net, 'oneShot');
  const peer = vi.spyOn(h.adapter, 'oneShot');
  const launch = vi.spyOn(h.installs, 'launch');
  const call = () => h.roles.oneShot(h.request, h.scope());
  return { ...h, t, net, peer, launch, call };
}

it('L05 AC 33, L21 AC 2: the title makes a private CLI job and one attributed subscription row', async () => {
  const h = setup();
  h.launch.mockImplementationOnce(async (kind, start) => {
    expect(kind).toBe('codex');
    expect(h.roles.owns(start)).toBe(true);
    expect(start).toMatchObject({
      agentId: h.agentId,
      credentialId: h.cli,
      drive: 'local',
      hostId: null,
      permissionMode: 'plan',
      bridge: null,
      model: { slug: 'm', effort: null },
    });
    expect(start.resumeExternalId).toBeUndefined();
    expect(readdirSync(start.cwd)).toEqual([]);
    return {
      ...h.facts,
      argv: ['local-peer'],
      env: {},
      mediation: 'handler',
      sandboxed: false,
      steer: false,
      effort: false,
    };
  });
  expect(await h.title()).toBe('Peer title');
  expect(h.peer).toHaveBeenCalledTimes(1);
  expect(h.launch).toHaveBeenCalledTimes(2);
  expect(h.net).not.toHaveBeenCalled();
  expect(h.rows()).toEqual([
    expect.objectContaining({
      purpose: 'title',
      agent_id: h.agentId,
      run_id: h.runId,
      root_run_id: h.runId,
      conversation_id: h.conversationId,
      status: 'ok',
      source: 'subscription',
      runtime: 'codex',
      credential_id: h.cli,
      model_slug: 'm',
      calls: null,
      input_tokens: 3,
      output_tokens: 0,
      estimated: 0,
      billed_micro: 0,
    }),
  ]);
  expect(h.scratches).toHaveLength(1);
  expect(h.scratches.some(existsSync)).toBe(false);
  expect(h.released).toHaveLength(1);
  expect(h.listeners.size).toBe(0);
});

it('L21 §5.2: retries a lost commit acknowledgement with the same key, keeps unknown counts null', async () => {
  const h = setup();
  const record = h.deps.usage.record;
  const write = vi.spyOn(h.deps.usage, 'record').mockImplementationOnce((event) => {
    record(event);
    throw new Error('test post-commit failure');
  });
  h.peer.mockResolvedValueOnce({ text: 'Summary', usage: null });
  expect(await h.call()).toEqual({ text: 'Summary', usage: null });
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[0]?.[0]).toMatchObject({ usage: null, calls: null });
  expect(write.mock.calls[0]?.[0]).toEqual(write.mock.calls[1]?.[0]);
  expect(h.rows()).toEqual([
    expect.objectContaining({
      purpose: 'handoff',
      run_id: h.runId,
      root_run_id: h.runId,
      session_id: h.sessionId,
      calls: null,
      input_tokens: 0,
      estimated: 1,
      estimate_reason: 'no-usage',
      cost_micro: null,
    }),
  ]);
  await h.roles.oneShot(
    { ...h.request, purpose: 'memory-consolidation', attribution: { agentId: h.agentId } },
    h.scope('fast'),
  );
  expect(h.rows()[1]).toMatchObject({
    purpose: 'memory-consolidation',
    agent_id: h.agentId,
    run_id: null,
  });
});

it('L04 AC 38: an explicit cross-provider role loses authority when consent changes during preparation', async () => {
  const h = setup();
  const forModelId = LOCAL_PRV + ':l';
  const before = () =>
    h.deps.modelPolicy.policy.resolveRole('title', { forModelId, agentId: h.agentId });
  expect(before()?.modelId).toBe(forModelId);
  h.conn.prepare('UPDATE model_defaults SET title_model_id=?').run(h.modelId);
  const role = before()!;
  expect(role.runtime).toBe('codex');
  h.installs.prepare = async () => {
    h.conn.exec('UPDATE model_defaults SET title_model_id=NULL');
    return { ...h.facts };
  };
  await expect(h.roles.oneShot(h.request, { role, forModelId })).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  expect(before()?.modelId).toBe(forModelId);
  expect(h.peer).not.toHaveBeenCalled();
  expect(h.net).not.toHaveBeenCalled();
});

it('L05 AC 33: timeouts affect only one title and an unresponsive CLI cannot hold the next invocation', async () => {
  const h = setup();
  h.peer.mockImplementationOnce(async () => new Promise(() => {}));
  const pending = h.title();
  await vi.waitFor(() => expect(h.peer).toHaveBeenCalledOnce());
  h.t.clock.advance(60_000);
  expect(await pending).toBe('Plan the launch');
  expect(h.peer.mock.calls[0]?.[0].signal.aborted).toBe(true);
  expect(h.rows()[0]).toMatchObject({
    status: 'aborted',
    estimated: 1,
    estimate_reason: 'aborted',
    cost_micro: null,
  });
  h.conn.exec("UPDATE conversations SET title_source='derived'");
  expect(await h.title()).toBe('Peer title');
  expect(h.rows()).toHaveLength(2);
  expect(new Set(h.scratches).size).toBe(2);
  expect(h.scratches.some(existsSync)).toBe(false);
  expect(h.net).not.toHaveBeenCalled();
  expect(h.listeners.size).toBe(0);
});

it('L04 AC 28: an unverified, unsupported, disabled or stale login never takes a native route', async () => {
  const h = setup();
  const scope = h.scope();
  const attempt = () => h.roles.oneShot(h.request, scope);
  h.facts.oneShot = false;
  expect(await h.title()).toBe('Plan the launch');
  await expect(attempt()).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  h.facts.oneShot = true;
  h.caps.oneShot = false;
  await expect(attempt()).rejects.toMatchObject({ code: 'runtime.one_shot_unsupported' });
  h.caps.oneShot = true;
  h.caps.models = ['other'];
  await expect(attempt()).rejects.toMatchObject({ code: 'runtime.one_shot_unsupported' });
  h.caps.models = ['m'];
  h.deps.directory.model(h.modelId)!.enabled = false;
  await expect(attempt()).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  h.deps.directory.model(h.modelId)!.enabled = true;
  h.installs.prepare = async () => {
    h.conn.prepare('UPDATE agents SET credential_id=?').run(h.key);
    return { ...h.facts };
  };
  await expect(attempt()).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(h.net).not.toHaveBeenCalled();
  expect(h.peer).not.toHaveBeenCalled();
  expect(h.rows()).toHaveLength(0);
});

it('L09 §5.13: do not count equivalent CLI cost against a billable period projection', async () => {
  const h = setup();
  h.deps.usage.maxNextCallCost = () => ({ micro: 500 });
  h.deps.budgets.overLimit = (call) => (call.projectedMicro ?? 0) > 100;
  const evaluate = vi.spyOn(h.deps.budgets, 'evaluate');
  expect(await h.roles.permit(h.modelId, h.agentId, 1000)).toBe(true);
  expect(await h.call()).toMatchObject({ text: 'Peer title' });
  expect(evaluate).toHaveBeenCalledWith(
    expect.objectContaining({ rootRunId: h.runId, inputTokens: 0, maxOutputTokens: 0 }),
  );
  h.conn.prepare('UPDATE agents SET credential_id=?').run(h.key);
  await expect(h.call()).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(h.net).not.toHaveBeenCalled();
});

it('L09 §5.13: native jobs retain their budget check and only provider-net records the call', async () => {
  const h = setup();
  h.conn.prepare('UPDATE agents SET credential_id=?').run(h.key);
  h.net.mockResolvedValueOnce({ text: 'Native', usage: null });
  const evaluate = vi
    .spyOn(h.deps.budgets, 'evaluate')
    .mockReturnValueOnce({ kind: 'approval', budgetId: 'run' });
  await expect(h.call()).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(evaluate).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: h.agentId, rootRunId: h.runId, maxOutputTokens: 2400 }),
  );
  h.state.over = true;
  expect(await h.roles.permit(h.modelId, h.agentId, 10)).toBe(false);
  await expect(h.call()).rejects.toMatchObject({ code: 'guardrail.denied' });
  h.state.over = false;
  expect(await h.call()).toEqual({ text: 'Native', usage: null });
  expect(h.net).toHaveBeenCalledOnce();
  expect(h.peer).not.toHaveBeenCalled();
  expect(h.rows()).toEqual([]);
});

it('L09 §5.13: a native job waits for its whole answer, and is checked again when its turn comes (R5755)', async () => {
  const h = setup();
  h.conn.prepare('UPDATE agents SET credential_id=?').run(h.key);
  h.net.mockResolvedValue({ text: 'Native', usage: null });
  const settle = vi.fn();
  type Answer = Awaited<ReturnType<typeof h.deps.budgets.admit>>;
  const go: ((answer: Answer) => void)[] = [];
  const admit = vi
    .spyOn(h.deps.budgets, 'admit')
    .mockImplementation(() => new Promise((resolve) => go.push(resolve)));
  const ok = { kind: 'ok', maxOutputTokens: 1, clamped: false, settle } as const;
  const first = h.call();
  await vi.waitFor(() => expect(go).toHaveLength(1));
  expect(admit.mock.calls[0]?.[2]).toEqual({ whole: true });
  expect(h.net).not.toHaveBeenCalled();
  go[0]?.(ok);
  expect(await first).toMatchObject({ text: 'Native' });
  expect(h.net).toHaveBeenCalledWith(expect.objectContaining({ settle }));
  expect(settle).toHaveBeenCalled();

  const second = h.call();
  await vi.waitFor(() => expect(go).toHaveLength(2));
  settle.mockClear();
  h.state.killed = true;
  go[1]?.(ok);
  await expect(second).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(h.net).toHaveBeenCalledOnce();
  expect(settle).toHaveBeenCalled();
});
