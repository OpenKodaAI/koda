import type { Agent } from '@koda/contracts/entities/agent';
import type { RunView } from '@koda/contracts/entities/session';
import type { WorkflowTrigger } from '@koda/contracts/entities/workflow';
import type { TaskDevelopment } from '@koda/contracts/entities/tasks';
import { draftSession } from '../handlers/conversations';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import { replyFor } from '../simulator/replies';
import { applyChange, SYSTEM } from './change';
import type { TaskRow } from './rows';

/** The runs of tasks in the mock Core (L17 §4.2–§4.4). They are the simulator's own runs. */

type Facet = NonNullable<TaskDevelopment['run']>;

const FACETS: Record<RunView['state'], Facet['state']> = {
  queued: 'waiting',
  held: 'waiting',
  paused: 'waiting',
  interrupted: 'waiting',
  waiting_approval: 'waiting',
  waiting_input: 'waiting',
  running: 'working',
  completed: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
};
const WAITS: Partial<Record<RunView['state'], NonNullable<Facet['waiting']>>> = {
  queued: 'queued',
  held: 'held',
  paused: 'paused',
  interrupted: 'interrupted',
  waiting_approval: 'answer',
  waiting_input: 'answer',
};
const TRIGGERS: Partial<Record<RunView['state'], WorkflowTrigger>> = {
  waiting_approval: 'agent-question',
  waiting_input: 'agent-question',
  completed: 'agent-finished',
  failed: 'agent-failed',
};
const OUTCOMES: Partial<Record<RunView['state'], 'finished' | 'failed' | 'stopped'>> = {
  completed: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
};
/** Kinds in which an assignment starts work; elsewhere it waits (L17 §4.3). */
const STARTS = new Set(['planned', 'in-progress', 'in-review', 'needs-you']);

export const works = (ctx: MockContext, agentId: string | undefined): agentId is Agent['id'] =>
  ctx.state.agents.some((agent) => agent.id === agentId && agent.state !== 'archived');

export function leadId(ctx: MockContext): Agent['id'] | undefined {
  const id = ctx.state.setting('workspace.leadAgentId');
  return typeof id === 'string' && works(ctx, id) ? id : undefined;
}

export const isLive = (row: TaskRow): boolean =>
  ['working', 'waiting'].includes(row.task.development?.run?.state ?? '');

/** Moves the task as the rule of `trigger` says, or leaves it (L17 §4.2). */
export function fireRule(ctx: MockContext, row: TaskRow, trigger: WorkflowTrigger): void {
  const { work } = ctx.state;
  const stateId = work.workflow.rules.find((rule) => rule.trigger === trigger)?.stateId;
  if (!stateId || stateId === row.task.stateId) return;
  if (row.task.status === 'cancelled' && trigger !== 'pr-merged') return;
  const { assigneeAgentId } = row.task;
  const actor = assigneeAgentId ? { kind: 'agent' as const, agentId: assigneeAgentId } : SYSTEM;
  applyChange(work, row, { move: { state: work.state(stateId), via: trigger } }, actor);
}

/** A wait that is over takes the task back to where it was (L17 §5.4). */
function endWait(ctx: MockContext, row: TaskRow): void {
  const { work } = ctx.state;
  if (row.task.status !== 'needs-you' || row.preWait === null) return;
  const move = row.history.find((event) => event.from !== undefined && !event.undone);
  if (move?.via !== 'agent-question') return;
  const state = work.state(row.preWait);
  applyChange(work, row, { move: { state, code: '::resumed', via: 'agent-question' } }, move.actor);
}

function conversationOf(ctx: MockContext, row: TaskRow, agentId: Agent['id']): string {
  const known = row.chats.get(agentId);
  if (known && ctx.state.conversations.get(known)?.status === 'active') return known;
  const title = `${row.task.key} · ${row.task.title}`.slice(0, 120);
  const conversation = draftSession(ctx, agentId, title);
  ctx.state.putConversation(conversation, true);
  row.chats.set(agentId, conversation.id);
  return conversation.id;
}

/** Queues one run of the assignee and links it. */
export function startAssignee(ctx: MockContext, row: TaskRow, said?: string): RunView['id'] {
  const agentId = row.task.assigneeAgentId ?? fail('tasks.no_assignee');
  if (!works(ctx, agentId)) fail('agent.archived', agentId);
  if (ctx.sim.runs.killSwitch) fail('guardrail.killed');
  const conversation = ctx.state.conversation(conversationOf(ctx, row, agentId));
  const text = said ?? `${row.task.key}: ${row.task.title}\n\n${row.task.description}`.trim();
  const reply = replyFor(conversation, [ctx.state.agent(agentId)], text) ?? fail('agent.no_lead');
  const log = ctx.sim.sessions.log(conversation.id);
  const author = { kind: said === undefined ? ('system' as const) : ('user' as const) };
  const message = ctx.sim.sessions.addMessage(log, author, [{ type: 'text', markdown: text }]);
  return ctx.sim.runs.enqueue(
    log,
    { ...reply, agentId, clientId: ctx.clientId },
    { inputMessageId: message.id },
  ).id;
}

export function stopRuns(ctx: MockContext, row: TaskRow): boolean {
  if (!isLive(row)) return false;
  const facet = row.task.development?.run;
  if (row.runId) ctx.sim.runs.stop(row.runId);
  else if (facet) setFacet(ctx, row, { ...facet, state: 'stopped', at: ctx.kernel.iso() });
  return true;
}

function setFacet(ctx: MockContext, row: TaskRow, run: Facet): void {
  row.task.development = { ...row.task.development, run };
  ctx.state.work.changed(row);
}

function onRun(ctx: MockContext, row: TaskRow, run: RunView): void {
  const { work } = ctx.state;
  const actor = { kind: 'agent' as const, agentId: run.agentId };
  if (row.runId !== run.id) {
    row.runId = run.id;
    work.log(row, { actor, code: `::run:started:${run.id}` });
  }
  setFacet(ctx, row, {
    agentId: run.agentId,
    state: FACETS[run.state],
    ...(WAITS[run.state] ? { waiting: WAITS[run.state] } : {}),
    // Its words are the model's; until it finished there are none.
    summary:
      run.state === 'completed'
        ? (ctx.state.conversations.get(run.conversationId)?.preview ?? '')
        : '',
    at: ctx.kernel.iso(),
    href: `/chat/${run.conversationId}`,
  });
  const outcome = OUTCOMES[run.state];
  if (outcome) work.log(row, { actor, code: `::run:${outcome}:${run.id}` });
  if (run.state === 'running' || outcome) endWait(ctx, row);
  const first = run.state === 'running' && !row.history.some((e) => e.dedup === run.id);
  if (first) {
    const started = row.history.find((event) => event.code === `::run:started:${run.id}`);
    if (started) started.dedup = run.id;
    fireRule(ctx, row, 'agent-started');
  }
  const trigger = TRIGGERS[run.state];
  if (trigger) fireRule(ctx, row, trigger);
}

/** Follows the simulator's runs that belong to a task. */
export function watchTaskRuns(ctx: MockContext): void {
  ctx.sim.runs.onTransition((run) => {
    for (const row of ctx.state.work.rows)
      if (row.chats.get(run.agentId) === run.conversationId) onRun(ctx, row, run);
  });
}

const ROUTING_MS = 1_200;

/** The lead of the demo gives the task to the agent with the least open work (L17 §5.3). */
function route(ctx: MockContext, row: TaskRow): void {
  if (!row.routing) return;
  const { work, agents } = ctx.state;
  const lead = leadId(ctx);
  const open = (id: string) =>
    work.rows.filter((other) => other.task.assigneeAgentId === id && other.closedAt === null)
      .length;
  const [agent] = agents
    .filter((candidate) => candidate.id !== lead && works(ctx, candidate.id))
    .sort((a, b) => open(a.id) - open(b.id));
  if (!agent || !lead) {
    row.routing = false;
    work.log(row, { actor: SYSTEM, code: '::routing-failed' });
    work.changed(row);
    return;
  }
  const actor = { kind: 'agent' as const, agentId: lead };
  followChange(ctx, row, applyChange(work, row, { assignee: agent.id }, actor));
}

/** What an assignment, a move or a comment of the person starts or stops (L17 §4.3). */
export function followChange(
  ctx: MockContext,
  row: TaskRow,
  applied: { moved: boolean; assigned: boolean },
): void {
  const { task } = row;
  if (applied.assigned) {
    stopRuns(ctx, row);
    if (row.routing) ctx.kernel.timers.setTimeout(() => route(ctx, row), ROUTING_MS);
    else if (task.assigneeAgentId && STARTS.has(task.status)) startAssignee(ctx, row);
    return;
  }
  if (!applied.moved) return;
  if (task.status === 'cancelled') stopRuns(ctx, row);
  else if (
    (task.status === 'planned' || task.status === 'in-progress') &&
    works(ctx, task.assigneeAgentId) &&
    !isLive(row)
  )
    startAssignee(ctx, row);
}

export function commented(ctx: MockContext, row: TaskRow, text: string): void {
  if (['done', 'cancelled'].includes(row.task.status)) return;
  if (works(ctx, row.task.assigneeAgentId)) startAssignee(ctx, row, text);
}
