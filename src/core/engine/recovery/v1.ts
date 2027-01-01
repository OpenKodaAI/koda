import * as z from 'zod';
import type { Principal } from '@koda/contracts/principal';
import type { V1RunsSchema } from '@koda/contracts/rpc/system';
import { toIso } from '../../kernel';
import type { Db } from '../../db';
import { NON_TERMINAL_SQL } from '../runs/rows';

/**
 * The frozen `system.v1.listRuns` / `stopRuns` (L01 §3.3, §5.9) over the run table: what a
 * `host:` client of any contract version may read and stop. `listRuns` names the active runs by
 * class (`waiting` = `waiting_approval` or `waiting_input`), oldest first, at most 500; absent
 * `states` = all four. `stopRuns` is L06's stop (row 24, with the run's descendants) of the runs
 * named, or of every non-terminal run, and counts the runs it ended.
 */

type V1Runs = z.infer<typeof V1RunsSchema>;

export type V1RunClass = 'running' | 'waiting' | 'queued' | 'held';

const STATUSES: Record<V1RunClass, readonly string[]> = {
  running: ['running'],
  waiting: ['waiting_approval', 'waiting_input'],
  queued: ['queued'],
  held: ['held'],
};
const ALL: readonly V1RunClass[] = ['running', 'waiting', 'queued', 'held'];
export const V1_LIST_LIMIT = 500;

const RowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  agent_id: z.string(),
  status: z.string(),
  started_at: z.number().nullable(),
});

export interface RunsV1Deps {
  db: Pick<Db, 'conn'>;
  /** L06 `runs.stop` (row 24) with the caller as principal. */
  stop(runId: string, principal: Principal): void;
}

export function createRunsV1(deps: RunsV1Deps) {
  const terminal = deps.db.conn
    .prepare(`select status not in ${NON_TERMINAL_SQL} from runs where id = ?`)
    .pluck();
  const ended = (runId: string) => (terminal.get(runId) as number | undefined) === 1;

  return {
    listRuns(states: readonly V1RunClass[] | undefined): V1Runs {
      const wanted = (states && states.length > 0 ? states : ALL).flatMap((s) => STATUSES[s]);
      const rows = z.array(RowSchema).parse(
        deps.db.conn
          .prepare(
            `select id, session_id, agent_id, status, started_at from runs
              where status in (select value from json_each(?))
              order by queued_at, id limit ?`,
          )
          .all(JSON.stringify(wanted), V1_LIST_LIMIT),
      );
      return {
        items: rows.map((r) => ({
          runId: r.id,
          sessionId: r.session_id,
          agentId: r.agent_id,
          state: r.status,
          startedAt: r.started_at === null ? null : toIso(r.started_at),
        })),
      };
    },

    stopRuns(runIds: readonly string[] | undefined, principal: Principal): { stopped: number } {
      const targets =
        runIds ??
        (deps.db.conn
          .prepare(`select id from runs where status in ${NON_TERMINAL_SQL} order by queue_ord`)
          .pluck()
          .all() as string[]);
      const live = [...new Set(targets)].filter((id) => terminal.get(id) === 0);
      for (const id of live) {
        // A parent's stop already ended its descendants (L06 §5.5).
        if (!ended(id)) deps.stop(id, principal);
      }
      return { stopped: live.filter(ended).length };
    },
  };
}

export type RunsV1 = ReturnType<typeof createRunsV1>;
