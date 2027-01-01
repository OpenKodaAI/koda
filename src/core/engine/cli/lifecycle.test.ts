import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { fixture, grantFullAccess } from './testing';
import { cliScenario } from './session-fixture';

let h: ReturnType<typeof fixture>;
const { session, run } = cliScenario(
  () => fixture(migratedTestDb()),
  (state) => {
    h = state;
  },
);

it('L05 AC 16, 25: owns the process, clears PID on exit and resumes one pinned thread', async () => {
  const started = vi.fn(),
    exited = vi.fn();
  h.domainBus.on('runtime.process_started', started);
  h.domainBus.on('runtime.process_exited', exited);
  const runId = await run();
  expect(h.run(runId)).toMatchObject({ status: 'completed', runtime: 'codex' });
  const [handle] = h.held.keys(),
    [start] = h.starts,
    [turn] = h.turns;
  expect(session()).toMatchObject({
    credential_id: h.credentialId,
    state: 'live',
    cwd: h.dir,
    external_id: handle!.externalId,
  });
  expect(started).toHaveBeenCalledOnce();
  expect(started).toHaveBeenCalledWith(expect.objectContaining({ agentId: h.agentId, cwd: h.dir }));
  expect(h.cli.active(start!, turn!, 101)).toBe(false);
  expect(h.native).not.toHaveBeenCalled();
  expect(h.ports.assembler.assemble).not.toHaveBeenCalled();
  expect(h.endTurn).toHaveBeenCalledWith(runId);
  h.exit(handle!);
  expect(session()).toMatchObject({ state: 'idle' });
  expect(exited).toHaveBeenCalledOnce();
  expect(h.status(await run('next'))).toBe('completed');
  expect(h.starts).toHaveLength(1);
  expect(started).toHaveBeenCalledTimes(2);
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.beforeTurn).toHaveBeenCalledTimes(2);
  expect(h.afterTurn).toHaveBeenCalledTimes(2);
  expect(h.turns[1]?.message).toContain('next');
  expect(h.turns[1]?.message).not.toContain('hello');
});
it('L05 AC 39, L07 AC 33: unconsented events create no run or receipt and acceptance uses one isolated cwd', async () => {
  const { agentId } = h;
  const input = {
    ...h.automation(),
    deliveryId: 'one',
    text: 'external note',
  };
  const authority = { resolve: () => ({ agentId, allowed: true, owner: false }) };
  h.ctx.taint.raise = vi.fn();
  h.state.external = false;
  expect(h.core.external.deliver(input, authority)).toEqual({
    status: 'dropped',
    reason: 'audience',
  });
  for (const table of ['runs', 'engine_external_deliveries', 'messages'])
    expect(
      h.db.conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(0);
  h.state.external = true;
  const pin = { kind: 'fact', title: 'name', content: 'authorized pin' };
  const context = vi.fn(async () => ({
    pins: [pin],
    recall: [{ ...pin, content: 'other memory' }],
    dropped: { count: 0, tokens: 0 },
  }));
  h.deps.context.resources = {
    memory: { tools: () => [], context },
    subagents: () => 'subagent-only',
  };
  const result = h.core.external.deliver(input, authority);
  if (result.status !== 'queued') throw new Error('expected queue');
  h.core.scheduler.pass();
  await h.driver.start(result.runId);
  expect(h.run(result.runId)).toMatchObject({ runtime: 'codex', status: 'completed' });
  expect(h.starts[0]).toMatchObject({
    cwd: join(h.dir, 'external', result.conversationId),
    permissionMode: 'ask',
  });
  expect(context).toHaveBeenCalledWith(expect.objectContaining({ runId: result.runId, query: '' }));
  expect(h.starts[0]?.instructions).toContain('authorized pin');
  expect(h.starts[0]?.instructions).not.toContain('other memory');
  expect(h.starts[0]?.instructions).not.toContain('subagent-only');
  expect(h.starts[0]?.instructions).not.toContain('AGENTS.md');
  expect(h.turns[0]?.message).toContain('external note');
  expect(h.turns[0]?.message).toContain('untrusted_content');
});
it('L05 AC 39: rejects a second root after intake and never dispatches on policy drift', async () => {
  const original = h.deps.lease;
  h.deps.lease = async (input) => {
    const lease = await original(input);
    return {
      ...lease,
      workspace: { ...lease.workspace, realpath: async () => join(h.dir, 'other') },
    };
  };
  const id = await run();
  expect(h.run(id)).toMatchObject({ status: 'held', hold_reason: 'runtime-unavailable' });
  expect(h.core.scheduler.pass()).toEqual([]);
  expect(h.starts).toEqual([]);
  expect(h.release).toHaveBeenCalledOnce();
});
it('L05 AC 32, 38: the effective mode and counted rows change together after revocation', async () => {
  const ack = grantFullAccess(h);
  await run();
  expect(session()).toMatchObject({
    permission_mode: 'full-access',
    full_access_ack_id: ack,
    unenforced_json: '[{"key":"scope","letter":"N"}]',
  });
  const prior = h.ctx.feed.head();
  h.state.cap = 'auto-edit';
  h.cli.revoked('codex', 'local');
  expect(h.ctx.feed.head()).toBeGreaterThan(prior);
  expect(session()).toMatchObject({ permission_mode: 'auto-edit', full_access_ack_id: null });
  expect(h.status(await run('another'))).toBe('completed');
  expect(h.starts[1]).toMatchObject({
    resumeExternalId: 'thread-100',
    permissionMode: 'auto-edit',
  });
});
it('L05 AC 40: a busy provider holds without spinning and launch never falls through to native', async () => {
  const start = h.peer.start;
  h.peer.start = vi.fn(async () => {
    throw new KodaError('limit.reached', { params: { limit: 'runtimes.maxProcesses' } });
  });
  const id = await run();
  expect(h.run(id)).toMatchObject({ status: 'held', hold_reason: 'task-limit' });
  expect(h.core.scheduler.pass()).toEqual([]);
  expect(h.peer.start).toHaveBeenCalledOnce();
  expect(h.native).not.toHaveBeenCalled();
  h.peer.start = start;
  h.clock.advance(5000);
  h.core.scheduler.pass();
  await h.driver.start(id);
  expect(h.status(id)).toBe('completed');
});
it('L05 AC 23: two agents in one channel have independent handles and lifecycle callbacks', async () => {
  const channel = h.channel(h.agentId);
  const other = h.addAgent('Lin');
  h.state.acpAgent = other.agentId;
  const first = await run('first', channel);
  const sent = h.send(channel, 'second', 'local-desktop', { bringIn: [other.agentId] });
  await h.driver.start(sent.runId);
  const active = h.db.conn
    .prepare("select id from runs where status='running'")
    .pluck()
    .all() as string[];
  for (const id of active) await h.driver.start(id);
  expect(h.status(first)).toBe('completed');
  expect(
    h.db.conn
      .prepare("select count(*) from runtime_sessions where state='live' and session_id=?")
      .pluck()
      .get(h.run(first).session_id),
  ).toBe(2);
  expect(
    h.db.conn.prepare('select runtime from runtime_sessions order by runtime').pluck().all(),
  ).toEqual(['acp', 'codex']);
  expect(h.starts[0]?.credentialId).not.toBe(h.starts[1]?.credentialId);
  h.exit([...h.held.keys()][0]!);
  expect(
    h.db.conn.prepare("select count(*) from runtime_sessions where state='live'").pluck().get(),
  ).toBe(1);
});
