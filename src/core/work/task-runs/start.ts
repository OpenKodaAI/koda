import type { Id } from '@koda/contracts/ids';
import { publishEvent, type WriteTx } from '../../db';
import type { RunProvenance, StartedRun } from '../../engine';
import { KodaError } from '../../kernel';
import { keyOf, systemWriter, type TaskRow } from '../board';
import { taskText, routingText, type Handoff } from './input';
import type { EngineRun, TaskRunDeps } from './ports';
import { personRun, routedRun, routingRun, type Starter } from './provenance';
import { lastRun, link } from './records';

/** Starting the runs of a task, in the transaction that decided to (L17 §5.3). */

/** The conversation of the task with the agent. It is reused until the user puts it away. */
function conversationOf(deps: TaskRunDeps, tx: WriteTx, task: TaskRow, agentId: string): string {
  const known = tx.conn
    .prepare('select conversation_id from task_conversations where task_id = ? and agent_id = ?')
    .pluck()
    .get(task.id, agentId) as string | undefined;
  if (known !== undefined && deps.engine.usable(known)) return known;
  const title = `${keyOf(task.key_n)} · ${task.title}`;
  const id = deps.engine.open(tx, { taskId: task.id, agentId, title });
  tx.conn
    .prepare(
      `insert into task_conversations (task_id, agent_id, conversation_id) values (?, ?, ?)
       on conflict (task_id, agent_id) do update set conversation_id = excluded.conversation_id`,
    )
    .run(task.id, agentId, id);
  return id;
}

interface Request {
  task: TaskRow;
  agentId: string;
  provenance: RunProvenance;
  text: string;
  /** The words are the user's own message, not a task put into words. */
  said?: boolean;
  /** Text of a third party or of a run that read some. */
  tainted: boolean;
  key: string;
}

/** Queues one run, or throws why it cannot start. The caller's change then does not happen. */
function queue(deps: TaskRunDeps, tx: WriteTx, input: Request): StartedRun {
  const { task, agentId } = input;
  if (!deps.agents.works(agentId))
    throw new KodaError('agent.archived', { params: { id: agentId } });
  const result = deps.engine.start(tx, {
    ...input.provenance,
    agentId,
    conversationId: conversationOf(deps, tx, task, agentId),
    session: 'active',
    taint: input.tainted ? ['task'] : [],
    message: {
      author: { kind: input.said ? 'user' : 'system' },
      blocks: [{ type: 'text', markdown: input.text }],
    },
    idempotencyKey: `task:${input.key}`,
  });
  if (result.status === 'refused')
    throw new KodaError(result.code, result.params ? { params: result.params } : {});
  return result;
}

/** What another agent did on the task before, for the one that goes on with it. */
function handoffFrom(deps: TaskRunDeps, tx: WriteTx, taskId: string, agentId: string) {
  const last = lastRun(tx, taskId);
  if (!last || last.agentId === agentId) return undefined;
  const run = deps.engine.run(last.runId);
  const text = run && deps.engine.handoff(run.sessionId);
  if (!run || !text) return undefined;
  const from = deps.agents.team().find((agent) => agent.id === last.agentId)?.name;
  const handoff: Handoff = { from: from ?? 'Another agent', text };
  return { handoff, tainted: deps.engine.tainted(run.sessionId) };
}

/** Starts the assignee. No other run of the task is live. */
export function startAssignee(
  deps: TaskRunDeps,
  tx: WriteTx,
  task: TaskRow,
  by: Starter,
  key: string,
  commentId?: string,
): StartedRun {
  const agentId = task.assignee_agent_id;
  if (agentId === null) throw new KodaError('tasks.no_assignee');
  const before = handoffFrom(deps, tx, task.id, agentId);
  const comment = commentId === undefined ? undefined : commentById(deps, task.id, commentId);
  const text = taskText(deps, task, { handoff: before?.handoff, commentId });
  const run = queue(deps, tx, {
    task,
    agentId,
    provenance:
      by.kind === 'person' ? personRun(task, by.principal) : routedRun(deps, task, by.run),
    text: comment === undefined ? text : `${text}\n\nThe user now says:\n${comment}`,
    said: comment !== undefined,
    tainted: task.origin_tainted === 1 || before?.tainted === true,
    key,
  });
  link(deps, tx, task.id, run.runId);
  return run;
}

export function commentById(deps: TaskRunDeps, taskId: string, id: string): string {
  // It was just written, or it waited for the run of another agent: among the newest either way.
  const event = deps.board.reads.comments(taskId, 100).find((row) => row.id === id);
  return event?.text ?? '';
}

/** A comment for an agent that is already in the conversation, or that it only names. */
export function sendComment(
  deps: TaskRunDeps,
  tx: WriteTx,
  input: {
    task: TaskRow;
    agentId: string;
    provenance: RunProvenance;
    text: string;
    key: string;
  },
): StartedRun {
  return queue(deps, tx, { ...input, said: true, tainted: input.task.origin_tainted === 1 });
}

/** Asks the lead who should do the task (§5.3). */
export function startRouting(
  deps: TaskRunDeps,
  tx: WriteTx,
  task: TaskRow,
  by: Extract<Starter, { kind: 'person' }>,
  key: string,
): StartedRun {
  const agentId = deps.agents.leadId();
  if (agentId === null) throw new KodaError('agent.no_lead');
  return queue(deps, tx, {
    task,
    agentId,
    provenance: routingRun(task, by.principal),
    text: routingText(deps, task),
    tainted: task.origin_tainted === 1,
    key,
  });
}

/** The lead did not name anyone: the task stays without an agent and the user hears of it once. */
export function routingFailed(deps: TaskRunDeps, tx: WriteTx, run: EngineRun): void {
  if (run.taskId === null) return;
  const task = deps.board.reads.find(run.taskId);
  if (!task || task.routing_principal === null) return;
  if (deps.engine.lastRouting(task.id)?.id !== run.id) return;
  deps.board.writes.edit(tx, task.id, { routingPrincipal: null }, systemWriter());
  deps.board.writes.log(tx, task.id, { code: '::routing-failed' }, systemWriter());
  const reason = run.status === 'completed' ? 'no_assignment' : `run_${run.status}`;
  publishEvent(
    deps,
    tx,
    'task.routing_failed',
    'system',
    { taskId: task.id as Id<'tsk'>, runId: run.id as Id<'run'>, reason },
    { entityKind: 'task', entityId: task.id },
  );
}
