import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createSessionsService } from '../runs/service';
import { attendedRun } from './check-run';
import type { WorkRunStart } from './ports';

let h: EngineHarness;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  h.ctx.taint.raise = vi.fn();
});
afterEach(() => h.close());

const count = (table: string) => h.db.conn.prepare(`select count(*) from ${table}`).pluck().get();

function setup(patch: Partial<WorkRunStart> = {}) {
  const { agentId, conversationId } = h.addAgent('Ada', { permissionMode: 'full-access' });
  const input: WorkRunStart = {
    ...attendedRun('task', 'system'),
    agentId,
    conversationId,
    session: 'active',
    taint: [],
    message: {
      author: { kind: 'system' },
      blocks: [{ type: 'text', markdown: '/remember the plan' }],
    },
    idempotencyKey: null,
    ...patch,
  };
  const start = (extra: Partial<WorkRunStart> = {}) =>
    h.db.write((tx) => h.core.work.start(tx, { ...input, ...extra }));
  return { agentId, conversationId, input, start };
}

it('R4127: stores everything the run answers for, and taints the session before the run exists', () => {
  const parent = setup();
  const root = parent.start();
  if (root.status !== 'queued') throw new Error('no root');
  const runsWhenTainted: unknown[] = [];
  h.ctx.taint.raise = vi.fn(() => void runsWhenTainted.push(count('runs')));
  const { agentId, conversationId } = h.addAgent('Bob', { permissionMode: 'full-access' });
  const result = parent.start({
    agentId,
    conversationId,
    trigger: 'delegate',
    purpose: 'sub-agent',
    principal: `agent:${parent.agentId}`,
    unattended: true,
    instructionSource: 'agent',
    modeCap: { mode: 'auto-edit', from: 'delegation' },
    chainDepth: 2,
    depth: 1,
    parentRunId: root.runId,
    rootRunId: root.runId,
    taskId: 'tsk_1',
    automationRunId: 'arn_1',
    lenderRunId: root.runId,
    taint: ['task', 'handoff'],
  });
  if (result.status !== 'queued') throw new Error('no run');
  expect(h.run(result.runId)).toMatchObject({
    session_id: result.sessionId,
    input_message_id: result.messageId,
    trigger: 'delegate',
    purpose: 'sub-agent',
    initiating_principal: `agent:${parent.agentId}`,
    unattended: 1,
    instruction_source: 'agent',
    permission_mode: 'auto-edit',
    mode_cap: 'auto-edit',
    mode_cap_from: 'delegation',
    chain_depth: 2,
    depth: 1,
    parent_run_id: root.runId,
    root_run_id: root.runId,
    task_id: 'tsk_1',
    automation_run_id: 'arn_1',
    lender_run_id: root.runId,
  });
  expect(h.ctx.taint.raise).toHaveBeenCalledTimes(2);
  expect(runsWhenTainted).toEqual([1, 1]);
  // The text of a started run is an instruction, never a command of the user.
  expect(
    h.db.conn
      .prepare("select payload->>'directive' from session_events where type='run.queued'")
      .pluck()
      .all(),
  ).toEqual([null, null]);
});

it('R4127: a cap never widens a narrower conversation', () => {
  const { start, conversationId } = setup({ modeCap: { mode: 'auto-edit', from: 'origin' } });
  h.db.write(({ conn }) =>
    conn.prepare("update conversations set permission_mode='plan' where id=?").run(conversationId),
  );
  const result = start();
  if (result.status !== 'queued') throw new Error('no run');
  expect(h.run(result.runId)).toMatchObject({ permission_mode: 'plan', mode_cap: 'auto-edit' });
});

it('R4127: a repeated key returns the first run, also after it ended', () => {
  const { start } = setup({ idempotencyKey: 'task:tsk_1:3' });
  const first = start();
  if (first.status !== 'queued') throw new Error('no run');
  h.core.commands.stop({ runId: first.runId }, 'local-desktop');
  expect(start()).toEqual({ ...first, status: 'duplicate' });
  expect(count('runs')).toBe(1);
  expect(count('messages')).toBe(1);
  expect(start({ idempotencyKey: 'task:tsk_1:4' }).status).toBe('queued');
});

it('R4127: every refusal is a result that writes nothing and leaves the caller its transaction', () => {
  const { start, agentId, input } = setup();
  const agent = h.agents.get(agentId);
  if (!agent) throw new Error('agent');
  const refused = (code: string, extra: Partial<WorkRunStart> = {}) => {
    const before = [count('sessions'), count('messages'), count('runs')];
    h.db.write((tx) => {
      const result = h.core.work.start(tx, { ...input, ...extra });
      expect(result).toMatchObject({ status: 'refused', code });
      tx.conn
        .prepare("insert into kernel_meta (key, value, updated_at) values (?, '1', 0)")
        .run(`kept:${code}`);
    });
    expect([count('sessions'), count('messages'), count('runs')]).toEqual(before);
    expect(
      h.db.conn.prepare('select 1 from kernel_meta where key=?').get(`kept:${code}`),
    ).toBeDefined();
  };
  h.engage(true);
  refused('guardrail.killed');
  h.engage(false);
  refused('conversation.not_found', { conversationId: h.ids.next('cnv') });
  refused('agent.not_found', { agentId: h.ids.next('agt') });
  const thread = h.extraConversation(agentId);
  h.db.write(({ conn }) =>
    conn.prepare("update conversations set external_thread_key='aut:x' where id=?").run(thread),
  );
  refused('run.external_session_required', { conversationId: thread });
  h.agents.set(agentId, { ...agent, state: 'archived' });
  refused('agent.archived');
  h.agents.set(agentId, { ...agent, modelId: null });
  refused('agent.no_model');
  h.agents.set(agentId, agent);
  h.ctx.taint.raise = undefined as never;
  refused('guardrail.denied', { taint: ['task'] });
  start();
  refused('conversation.busy', { session: 'fresh' });
  for (let i = 0; i < 20; i += 1) expect(start().status).toBe('queued');
  refused('queue.full');
});

it('L18 §5.8: a fresh start closes the finished session and opens an empty one', () => {
  const { start } = setup();
  const first = start({ session: 'fresh' });
  if (first.status !== 'queued') throw new Error('no run');
  h.core.commands.stop({ runId: first.runId }, 'local-desktop');
  const second = start({ session: 'fresh' });
  if (second.status !== 'queued') throw new Error('no run');
  expect(second.sessionId).not.toBe(first.sessionId);
  expect(second.conversationId).toBe(first.conversationId);
  expect(h.db.conn.prepare('select status, seed from sessions order by rowid').all()).toEqual([
    { status: 'closed', seed: 'empty' },
    { status: 'active', seed: 'empty' },
  ]);
});

it('R4127: a run disappears with the transaction of the caller that failed', () => {
  const { input } = setup();
  expect(() =>
    h.db.write((tx) => {
      h.core.work.start(tx, input);
      throw new Error('the task row failed');
    }),
  ).toThrow('the task row failed');
  expect([count('runs'), count('messages'), count('sessions')]).toEqual([0, 0, 0]);
});

it('L09 §5.6: a retry keeps the source, cap and depth of the run it repeats', async () => {
  const { start, agentId } = setup({
    instructionSource: 'agent',
    modeCap: { mode: 'ask', from: 'origin' },
    chainDepth: 3,
    taskId: 'tsk_1',
    unattended: true,
  });
  const first = start();
  if (first.status !== 'queued') throw new Error('no run');
  h.core.scheduler.pass();
  const messageId = h.core.writer.startAgentMessage(first.runId, agentId);
  h.core.writer.delta(messageId, 'text', 'reply');
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(first.runId, 'final', 'system');
  const service = createSessionsService(h.core, (id) => h.conversations.get(id));
  const retried = await service.retry({ messageId }, 'local-desktop');
  expect(h.run(retried.value.runId)).toMatchObject({
    trigger: 'retry',
    initiating_principal: 'local-desktop',
    instruction_source: 'agent',
    permission_mode: 'ask',
    mode_cap: 'ask',
    mode_cap_from: 'origin',
    chain_depth: 3,
    task_id: 'tsk_1',
    unattended: 0,
  });
});
