import type { TaskDevelopment } from '@koda/contracts/entities/tasks';
import { toIso } from '../../kernel';
import type { EngineRun, TaskRunDeps } from './ports';

type RunFacet = NonNullable<TaskDevelopment['run']>;

/** L17 §4.4. */
const STATES: Record<EngineRun['status'], RunFacet['state']> = {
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

/** Only two of the waiting states wait for the person; the task says which it is. */
const WAITS: Partial<Record<EngineRun['status'], NonNullable<RunFacet['waiting']>>> = {
  queued: 'queued',
  held: 'held',
  paused: 'paused',
  interrupted: 'interrupted',
  waiting_approval: 'answer',
  waiting_input: 'answer',
};

const SUMMARY_MAX = 140;

/** The newest linked run of each task. Its words are the model's; none is an honest answer. */
export function runFacets(
  deps: TaskRunDeps,
  taskIds: readonly string[],
): ReadonlyMap<string, RunFacet> {
  const rows = deps.db.conn
    .prepare(
      `select task_id as taskId, run_id as runId from (
         select task_id, run_id, row_number() over (
           partition by task_id order by started_at desc, rowid desc) as n
           from task_runs where task_id in (select value from json_each(?)))
        where n = 1`,
    )
    .all(JSON.stringify(taskIds)) as { taskId: string; runId: string }[];
  const facets = new Map<string, RunFacet>();
  for (const { taskId, runId } of rows) {
    const run = deps.engine.run(runId);
    if (!run) continue;
    const waiting = WAITS[run.status];
    facets.set(taskId, {
      agentId: run.agentId as RunFacet['agentId'],
      state: STATES[run.status],
      ...(waiting ? { waiting } : {}),
      summary: run.status === 'completed' ? deps.engine.said(runId).slice(0, SUMMARY_MAX) : '',
      at: toIso(run.at),
      href: `/chat/${run.conversationId}`,
    });
  }
  return facets;
}
