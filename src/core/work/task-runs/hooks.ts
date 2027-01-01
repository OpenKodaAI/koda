import { isKodaError, KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import {
  firstOf,
  isClosed,
  keyOf,
  systemWriter,
  type TaskChanged,
  type TaskRow,
  type TaskRunHooks,
  type Writer,
} from '../board';
import { commentText } from './input';
import type { EngineRun, TaskRunDeps } from './ports';
import { overLimit, personRun, type Starter } from './provenance';
import { isWork, stopAll } from './records';
import { commentById, sendComment, startAssignee, startRouting } from './start';

/** What a change of a task or a comment does to its runs (L17 §4.3). */

const isPerson = (by: Writer) => by.actor.kind === 'user';

/** Kinds in which an assignment starts work. In a backlog or a closed state it waits. */
const STARTS = new Set(['planned', 'in-progress', 'in-review', 'needs-you']);

export function runHooks(deps: TaskRunDeps): Pick<TaskRunHooks, 'changed' | 'commented'> {
  const { board, engine } = deps;
  const rowOf = (taskId: string): TaskRow => {
    const row = board.reads.find(taskId);
    if (!row) throw new KodaError('tasks.not_found');
    return row;
  };
  const keyFor = (task: TaskRow) => `${task.id}:v${task.version.toString()}`;

  /** The lead named somebody for the task it was asked about. */
  function routed(tx: WriteTx, task: TaskRow, routing: EngineRun): boolean {
    stopAll(deps, tx, task.id, 'system', isWork);
    if (task.assignee_agent_id === null) return false;
    const answered = () =>
      board.writes.edit(tx, task.id, { routingPrincipal: null }, systemWriter());
    if (!STARTS.has(task.status)) {
      answered();
      return false;
    }
    if (overLimit(deps, task)) {
      const state = firstOf(tx, 'needs-you');
      board.writes.edit(
        tx,
        task.id,
        { move: { state, cause: 'limit' }, waitingReason: 'chain_limit', routingPrincipal: null },
        systemWriter(),
      );
      return false;
    }
    startAssignee(deps, tx, task, { kind: 'routing', run: routing }, keyFor(task));
    answered();
    return true;
  }

  function assigned(tx: WriteTx, change: TaskChanged, lead: boolean): boolean {
    const { by } = change;
    const task = rowOf(change.task.id);
    const routing = by.run?.routesTaskId === task.id ? engine.run(by.run.runId) : undefined;
    if (routing) return routed(tx, task, routing);
    // Another agent or Koda itself: the task waits for a person's Start.
    if (!isPerson(by)) return false;
    stopAll(deps, tx, task.id, by.principal);
    const person: Starter = { kind: 'person', principal: by.principal };
    if (lead) startRouting(deps, tx, task, person, keyFor(task));
    else if (task.assignee_agent_id === null || !STARTS.has(task.status)) return false;
    else startAssignee(deps, tx, task, person, keyFor(task));
    return true;
  }

  /**
   * An archived agent does not keep a person from moving the task or writing on it (AC 32), and
   * neither does the kill switch (R4641).
   */
  function ready(task: TaskRow): task is TaskRow & { assignee_agent_id: string } {
    const { assignee_agent_id: agentId } = task;
    return agentId !== null && deps.agents.works(agentId) && !deps.killSwitch.isEngaged();
  }

  function moved(tx: WriteTx, change: TaskChanged): boolean {
    const { by, move } = change;
    if (!move) return false;
    const task = rowOf(change.task.id);
    if (task.status === 'cancelled') {
      // The agent that closes its own task still has to say so.
      if (by.actor.kind === 'agent' && by.run) return false;
      stopAll(deps, tx, task.id, by.principal);
      if (task.routing_principal !== null)
        board.writes.edit(tx, task.id, { routingPrincipal: null }, systemWriter());
      return false;
    }
    if (!isPerson(by) || move.cause !== 'move' || !ready(task)) return false;
    if (task.status !== 'planned' && task.status !== 'in-progress') return false;
    if (engine.live(task.id).length > 0) return false;
    startAssignee(deps, tx, task, { kind: 'person', principal: by.principal }, keyFor(task));
    return true;
  }

  return {
    changed(change, tx) {
      return change.assignment ? assigned(tx, change, change.assignment.lead) : moved(tx, change);
    },

    commented({ task: { id }, by, eventId, mentions }, tx) {
      if (!isPerson(by)) return;
      const task = rowOf(id);
      if (isClosed(task.status)) return;
      const key = keyOf(task.key_n);
      const own = personRun(task, by.principal);
      const text = () => commentText(key, commentById(deps, id, eventId));
      for (const agentId of new Set(mentions)) {
        if (agentId === task.assignee_agent_id || !deps.agents.works(agentId)) continue;
        attempt(deps, id, () =>
          sendComment(deps, tx, {
            task,
            agentId,
            // An ordinary message to that agent. It is no run of the task (§5.11).
            provenance: { ...own, trigger: 'user', taskId: null, chainDepth: 0 },
            text: text(),
            key: `comment:${eventId}:${agentId}`,
          }),
        );
      }
      if (!ready(task)) return;
      const live = engine.live(id).filter(isWork);
      // The agent before still works. Its end starts this one with the comment (§4.3).
      if (live.some((run) => run.agentId !== task.assignee_agent_id)) return;
      const commentKey = `comment:${eventId}`;
      if (live.length > 0)
        sendComment(deps, tx, {
          task,
          agentId: task.assignee_agent_id,
          provenance: own,
          text: text(),
          key: commentKey,
        });
      else {
        const person: Starter = { kind: 'person', principal: by.principal };
        startAssignee(deps, tx, task, person, commentKey, eventId);
      }
    },
  };
}

/** A mentioned agent that cannot run does not take the comment back. */
function attempt(deps: TaskRunDeps, taskId: string, start: () => unknown): void {
  try {
    start();
  } catch (error) {
    if (!isKodaError(error) || error.code === 'core.internal') throw error;
    deps.warn('a mentioned agent did not start', { taskId, code: error.code });
  }
}
