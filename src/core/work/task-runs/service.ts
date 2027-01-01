import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { isClosed, systemWriter, writerOf, type TaskRow } from '../board';
import type { TaskRunsModule } from './index';
import type { TaskRunDeps } from './ports';
import { stopAll } from './records';
import { startAssignee } from './start';

/** `tasks.start` and `tasks.stop` (L17 §3.1): what a person asks for in so many words. */
export function taskRunServices(deps: TaskRunDeps): TaskRunsModule['services'] {
  const { board, engine, db } = deps;
  const rowOf = (id: string): TaskRow => {
    const row = board.reads.find(id);
    if (!row) throw new KodaError('tasks.not_found');
    return row;
  };
  return {
    start: ({ id }, caller) =>
      db.write((tx) => {
        const { principal } = writerOf(caller.principal);
        const task = rowOf(id);
        if (task.assignee_agent_id === null) throw new KodaError('tasks.no_assignee');
        if (!deps.agents.works(task.assignee_agent_id)) throw new KodaError('agent.archived');
        if (engine.live(id).length > 0) throw new KodaError('tasks.already_running');
        const by = { kind: 'person' as const, principal };
        const run = startAssignee(deps, tx, task, by, `start:${deps.ids.ulid()}`);
        return { value: { runId: run.runId as Id<'run'> }, changeSeq: deps.feed.head() };
      }),
    stop: ({ id }, caller) =>
      db.write((tx) => {
        const { principal } = writerOf(caller.principal);
        const task = rowOf(id);
        if (!stopAll(deps, tx, id, principal)) throw new KodaError('tasks.not_running');
        if (task.routing_principal !== null)
          board.writes.edit(tx, id, { routingPrincipal: null }, systemWriter());
        return { value: { ok: true as const }, changeSeq: deps.feed.head() };
      }),
  };
}

/** A second assignment to the same agent: the task goes on, or starts again (L20 §5.10). */
export function ensureRunning(
  deps: TaskRunDeps,
  tx: WriteTx,
  taskId: string,
  principal: Principal,
): void {
  const task = deps.board.reads.find(taskId);
  if (!task || isClosed(task.status) || deps.engine.live(taskId).length > 0) return;
  const by = { kind: 'person' as const, principal };
  startAssignee(deps, tx, task, by, `start:${deps.ids.ulid()}`);
}
