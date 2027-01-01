import type { Db } from '../../db';
import { readRun, type RunRow } from '../runs/rows';
import { workerOfRun } from './worker-rows';

/**
 * The run whose agent slot a delegated worker uses (L06 §5.4, L19 §5.3): the nearest run of the
 * same agent among the callers that wait on this branch. `caller` waits, because it delegates.
 */
export function lenderOf(db: Pick<Db, 'conn'>, caller: RunRow, agentId: string): string | null {
  let run: RunRow | undefined = caller;
  while (run) {
    if (run.agent_id === agentId) return run.id;
    const worker = workerOfRun(db, run.id);
    // The one that started any other run goes on by itself, so it has nothing to lend.
    if (worker?.origin !== 'delegate' || worker.detached === 1 || !worker.parent_run_id)
      return null;
    run = readRun(db, worker.parent_run_id);
  }
  return null;
}
