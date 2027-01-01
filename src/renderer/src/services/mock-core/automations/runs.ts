import type { AutomationRun } from '@koda/contracts/entities/automation-runs';
import type { RunView } from '@koda/contracts/entities/session';
import { newConversation } from '../seed';
import { fail } from '../kernel';
import type { MockContext } from '../handlers/types';
import { textOf } from '../handlers/messages';
import { tokensOf, usageOf } from '../usage/rows';
import { replyFor } from '../simulator/replies';
import { unconfirmed } from './enable';
import { TERMINAL, type StoredAutomation, type StoredRun } from './state';

/** Run now, test and cancel (L18 §3.2, §4.2). The simulator of the mock plays the run itself. */

const HOUR = 3_600_000;
const SUMMARY_MAX = 280;

function assertRunnable(ctx: MockContext, row: StoredAutomation): void {
  const agent = ctx.state.agents.find((candidate) => candidate.id === row.agentId);
  if (!agent) fail('automation.agent_missing');
  if (agent.state === 'archived') fail('agent.archived', agent.id);
  if (ctx.sim.runs.killSwitch) fail('guardrail.killed');
  if (agent.state === 'paused') fail('automation.disabled_agent');
  if (row.runs.some((run) => !TERMINAL.has(run.status))) fail('automation.already_running');
  const from = Math.floor(ctx.kernel.now() / HOUR) * HOUR;
  const counted = (runs: StoredRun[]) =>
    runs.filter((run) => run.status !== 'skipped' && Date.parse(run.startedAt) >= from).length;
  const all = [...ctx.state.automations.rows.values()].reduce((sum, r) => sum + counted(r.runs), 0);
  if (
    counted(row.runs) >= row.maxRunsPerHour ||
    all >= Number(ctx.state.setting('automations.maxRunsPerHour'))
  )
    fail('automation.rate_limited');
}

/** The hidden conversation all runs of one automation share. */
function conversationFor(ctx: MockContext, row: StoredAutomation, agentId: `agt_${string}`) {
  if (row.conversationId && ctx.state.conversations.has(row.conversationId))
    return row.conversationId;
  const id = ctx.kernel.newId('cnv');
  ctx.state.putConversation(
    newConversation(id, ctx.kernel.iso(), {
      kind: 'session',
      title: row.name,
      titleSource: 'user',
      agentIds: [agentId],
      leadAgentId: agentId,
      origin: row.owner === 'agent' ? 'routine' : 'automation',
      hidden: true,
    }),
    true,
  );
  row.conversationId = id;
  return id;
}

/** Starts the simulated run of `run`, or ends it when its agent cannot work. */
function play(ctx: MockContext, row: StoredAutomation, run: StoredRun): void {
  const agent = ctx.state.agent(row.agentId ?? '');
  if (agent.modelId === null && row.modelId === undefined) {
    Object.assign(run, {
      status: 'failed',
      endedAt: ctx.kernel.iso(),
      durationSeconds: 0,
      error: { code: 'agent.no_model' },
    });
    return;
  }
  const conversationId = conversationFor(ctx, row, agent.id);
  const log = ctx.sim.sessions.log(conversationId);
  // One line of the demo answers. The instruction names no other agent and no command here.
  const chat = { ...ctx.state.conversation(conversationId), kind: 'dm' as const };
  const reply = replyFor(chat, [agent], row.prompt.replace(/^\s*\//, ''));
  if (!reply) fail('agent.no_lead', conversationId);
  const message = ctx.sim.sessions.addMessage(log, { kind: 'user' }, [
    { type: 'text', markdown: row.prompt },
  ]);
  Object.assign(run, { live: true, conversationId, sessionId: log.sessionId });
  const started = ctx.sim.runs.enqueue(log, reply, { inputMessageId: message.id });
  run.runId = started.id;
}

export function start(
  ctx: MockContext,
  row: StoredAutomation,
  cause: 'manual' | 'test',
): AutomationRun['id'] {
  if (row.pausedReason === 'import' || unconfirmed(row)) fail('automation.needs_confirmation');
  assertRunnable(ctx, row);
  const run: StoredRun = {
    id: ctx.kernel.newId('arn'),
    automationId: row.id,
    cause,
    status: 'queued',
    startedAt: ctx.kernel.iso(),
    endedAt: null,
    durationSeconds: null,
    summary: '',
    tokens: null,
    billedUsd: null,
    equivalentUsd: null,
    origin: 'local',
  };
  row.runs.unshift(run);
  play(ctx, row, run);
  sync(ctx, row, run);
  ctx.kernel.change('automations', row.id);
  return run.id;
}

const STATUS: Record<RunView['state'], AutomationRun['status']> = {
  queued: 'queued',
  running: 'running',
  waiting_approval: 'running',
  waiting_input: 'running',
  held: 'running',
  paused: 'running',
  interrupted: 'running',
  completed: 'success',
  failed: 'failed',
  cancelled: 'cancelled',
};

/** Copies the state of the simulated run. True when it changed. */
function sync(ctx: MockContext, row: StoredAutomation, run: StoredRun): boolean {
  if (!run.live || run.runId === undefined) return false;
  const { log, run: played } = ctx.sim.sessions.run(run.runId);
  const status = STATUS[played.state];
  if (status === run.status) return false;
  run.status = status;
  if (played.startedAt) run.startedAt = played.startedAt;
  if (!TERMINAL.has(status)) return true;
  run.live = false;
  run.endedAt = played.endedAt ?? ctx.kernel.iso();
  run.durationSeconds = Math.max(
    0,
    Math.floor((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000),
  );
  const answer = log.messages.findLast((message) => message.runId === run.runId);
  if (answer && status === 'success') run.summary = textOf(answer).slice(0, SUMMARY_MAX);
  if (played.error)
    run.error = {
      code: played.error.code,
      ...(played.error.message.params ? { params: played.error.message.params } : {}),
    };
  const calls = ctx.sim.usage.rows().filter((call) => call.runId === run.runId);
  const { billedUsd, equivalentUsd } = usageOf(calls);
  Object.assign(run, {
    tokens: calls.reduce((sum, call) => sum + tokensOf(call), 0),
    billedUsd,
    equivalentUsd,
  });
  return true;
}

/** Brings every open run up to date after something changed in a conversation. */
export function syncRuns(ctx: MockContext, conversationId: string): void {
  for (const row of ctx.state.automations.rows.values()) {
    if (row.conversationId !== conversationId) continue;
    const changed = row.runs.filter((run) => sync(ctx, row, run));
    if (changed.length > 0) ctx.kernel.change('automations', row.id);
  }
}

export function cancel(ctx: MockContext, runId: string): void {
  const { row, run } = ctx.state.automations.run(runId);
  if (TERMINAL.has(run.status)) fail('automation.run_not_active');
  if (run.runId) ctx.sim.runs.stop(run.runId);
  sync(ctx, row, run);
  if (!TERMINAL.has(run.status)) run.status = 'cancelled';
  ctx.kernel.change('automations', row.id);
}
