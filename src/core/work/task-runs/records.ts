import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type Db, type WriteTx } from '../../db';
import { systemWriter } from '../board';
import type { EngineRun, TaskRunDeps } from './ports';

/** `task_runs`: which run works on a task now, and how the earlier ones ended (L17 §2.2). */

export type Outcome = 'finished' | 'failed' | 'stopped';

const OUTCOMES: Partial<Record<EngineRun['status'], Outcome>> = {
  completed: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
};

export const isOver = (run: EngineRun): boolean => OUTCOMES[run.status] !== undefined;

export interface TaskRun {
  runId: string;
  taskId: string;
  agentId: string;
  endedAt: number | null;
}

const COLUMNS = `run_id as runId, task_id as taskId, agent_id as agentId, ended_at as endedAt`;
/** The assignee's work, not the question to the lead nor a worker's part of it. */
export const isWork = (run: EngineRun): boolean =>
  run.purpose !== 'routing' && run.parentRunId === null;

type Conn = Pick<Db | WriteTx, 'conn'>;

export const lastRun = ({ conn }: Conn, taskId: string) =>
  conn
    .prepare(
      `select ${COLUMNS} from task_runs where task_id = ? order by started_at desc, rowid desc limit 1`,
    )
    .get(taskId) as TaskRun | undefined;

export const recorded = ({ conn }: Conn, runId: string) =>
  conn.prepare(`select ${COLUMNS} from task_runs where run_id = ?`).get(runId) as
    TaskRun | undefined;

const active = ({ conn }: Conn, taskId: string) =>
  conn.prepare('select 1 from task_runs where task_id = ? and ended_at is null').get(taskId) !==
  undefined;

const milestone = (deps: TaskRunDeps, tx: WriteTx, run: EngineRun, taskId: string, what: string) =>
  deps.board.writes.log(
    tx,
    taskId,
    { code: `::run:${what}:${run.id}` },
    systemWriter({ kind: 'agent', agentId: run.agentId as Id<'agt'> }),
  );

/** Makes a queued run the one that works on the task. A later one waits for its turn. */
export function link(deps: TaskRunDeps, tx: WriteTx, taskId: string, runId: string): void {
  const run = deps.engine.run(runId);
  if (!run || active(tx, taskId) || recorded(tx, runId)) return;
  const startedBy: Principal = run.principal;
  tx.conn
    .prepare(
      `insert into task_runs (run_id, task_id, agent_id, conversation_id, started_by, started_at)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(run.id, taskId, run.agentId, run.conversationId, startedBy, deps.clock.now());
  milestone(deps, tx, run, taskId, 'started');
  publishEvent(
    deps,
    tx,
    'task.run_linked',
    'system',
    { taskId: taskId as Id<'tsk'>, runId: run.id as Id<'run'> },
    { entityKind: 'task', entityId: taskId },
  );
}

/** Writes how a run ended, once. False while it still goes on, or when it was written before. */
export function close(deps: TaskRunDeps, tx: WriteTx, runId: string): TaskRun | undefined {
  const row = recorded(tx, runId);
  const run = deps.engine.run(runId);
  const outcome = run && OUTCOMES[run.status];
  if (!row || row.endedAt !== null || !run || !outcome) return undefined;
  tx.conn
    .prepare('update task_runs set ended_at = ?, outcome = ? where run_id = ?')
    .run(deps.clock.now(), outcome, runId);
  milestone(deps, tx, run, row.taskId, outcome);
  return row;
}

/** Ends every run of the task before anything new starts, so there is never a second one. */
export function stopAll(
  deps: TaskRunDeps,
  tx: WriteTx,
  taskId: string,
  principal: Principal,
  which: (run: EngineRun) => boolean = () => true,
): boolean {
  const runs = deps.engine.live(taskId).filter(which);
  // The queued ones first: a stop of the head must not let the next one begin.
  for (const run of [...runs].reverse()) {
    deps.engine.stop(tx, run.id, principal);
    close(deps, tx, run.id);
  }
  return runs.length > 0;
}
