import * as z from 'zod';
import { principalKind } from '@koda/contracts/principal';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import { createKernelMeta, type WorkEvents, type WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import { isClosed } from '../board';
import type { TaskRunDeps } from './ports';
import { close, isOver, isWork, lastRun, link } from './records';
import { routingFailed, startAssignee } from './start';

/**
 * What follows the end of a run (L17 §4.3). It reads stored events, so a Core that died after the
 * run ended does the same after its restart, and doing it twice changes nothing.
 */
const ENDS = ['run.completed', 'run.failed', 'run.cancelled'] as const;

const Row = z.object({
  name: z.string(),
  principal: PrincipalSchema,
  eventId: z.string().nullable(),
});

/**
 * The sealing step of a restore and an import writes it: the newest event of the copy. A comment of
 * the copy waits for nobody, because replaced data starts nothing by itself (R4739).
 */
const REPLACED = 'task-runs.replacedAt';

/** The newest comment a person wrote since the task was last given to somebody. */
function waitingComment(deps: TaskRunDeps, { conn }: WriteTx, taskId: string) {
  const rows = conn
    .prepare(
      `select name, principal, payload->>'$.eventId' as eventId from events
        where entity_kind = 'task' and entity_id = ? and seq > coalesce((
          select max(seq) from events where entity_kind = 'task' and entity_id = ?
             and name = 'task.assigned'), 0) and seq > ?
          and name = 'task.commented' order by seq desc`,
    )
    .all(taskId, taskId, Number(createKernelMeta(deps).get(REPLACED) ?? 0));
  for (const row of rows) {
    const event = Row.safeParse(row);
    if (!event.success || event.data.eventId === null) continue;
    const { principal, eventId } = event.data;
    if (['local-desktop', 'device'].includes(principalKind(principal)))
      return { principal, eventId };
  }
  return undefined;
}

/**
 * The agent that took over gets the comment that waited for the one before (§4.3). It is tried
 * again when a model can be reached: right after a start the vault is locked.
 */
function takeOver(deps: TaskRunDeps, tx: WriteTx, taskId: string): void {
  const task = deps.board.reads.find(taskId);
  const agentId = task?.assignee_agent_id;
  if (!task || !agentId || isClosed(task.status) || !deps.agents.works(agentId)) return;
  if (lastRun(tx, taskId)?.agentId === agentId || deps.engine.live(taskId).length > 0) return;
  const comment = waitingComment(deps, tx, taskId);
  if (!comment) return;
  try {
    const by = { kind: 'person' as const, principal: comment.principal };
    startAssignee(deps, tx, task, by, `comment:${comment.eventId}`, comment.eventId);
  } catch (error) {
    // The comment is stored and the task shows Start: nothing is lost but the automatic start.
    if (!isKodaError(error) || error.code === 'core.internal') throw error;
    deps.warn('a waiting comment did not start its agent', { taskId, code: error.code });
  }
}

/** Tries again for every task whose new agent has not begun after the one before ended. */
export function retryTakeOvers(deps: TaskRunDeps): void {
  deps.db.write((tx) => {
    for (const taskId of deps.board.reads.openAssigned())
      if (lastRun(tx, taskId)) takeOver(deps, tx, taskId);
  });
}

export function settle(deps: TaskRunDeps, tx: WriteTx, runId: string): void {
  const run = deps.engine.run(runId);
  if (!run) return;
  if (run.purpose === 'routing') {
    routingFailed(deps, tx, run);
    return;
  }
  if (run.parentRunId !== null) return;
  const ended = close(deps, tx, runId);
  const taskId = ended?.taskId ?? run.taskId;
  if (taskId === null) return;
  const next = deps.engine.live(taskId).find(isWork);
  if (next) link(deps, tx, taskId, next.id);
  else if (ended) takeOver(deps, tx, taskId);
}

export function consumeRunEnds(deps: TaskRunDeps, events: WorkEvents): void {
  events.consume({
    name: 'task-runs',
    events: ENDS,
    handle: (event, tx) => settle(deps, tx, event.payload.runId),
    // Whatever was missed left a run that still counts as the active one of its task.
    rebuild(tx) {
      const open = tx.conn.prepare('select run_id from task_runs where ended_at is null').pluck();
      for (const runId of open.all() as string[]) settle(deps, tx, runId);
      deps.board.writes.endWaits(tx, (runId) => {
        const run = deps.engine.run(runId);
        return run !== undefined && isOver(run);
      });
      for (const taskId of deps.board.reads.routing()) {
        const run = deps.engine.lastRouting(taskId);
        if (run && isOver(run)) routingFailed(deps, tx, run);
      }
    },
  });
}
