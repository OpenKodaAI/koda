import type { EngineRuns } from '../../engine';
import type { SafetyArea } from './guardrails-safety';
import type { Kernel } from './types';

/**
 * What the offline limit of a host does to its runs (L24b §5.26): the same as the kill switch, but
 * for the ones of an installed automation, which are there to work without a desktop.
 */
export function offlineRuns(
  k: Kernel,
  deps: {
    engine: Pick<EngineRuns, 'transitions' | 'ctx'>;
    approvals: Pick<SafetyArea['approvals'], 'cancel'>;
    /** Ends the background commands of a session. */
    jobs: { killForSession(sessionId: string): number };
  },
) {
  const open = k.db.conn.prepare(
    `select r.id, r.session_id as session from runs r
       join link_runs l on l.run_id = r.root_run_id
      where l.install_id is null
        and r.status in ('queued', 'held', 'running', 'waiting_approval', 'waiting_input')`,
  );
  const paused = k.db.conn
    .prepare(
      `select r.id from json_each(?) j join runs r on r.id = j.value where r.status = 'paused'`,
    )
    .pluck();

  return {
    pause(): string[] {
      const runs = open.all() as { id: string; session: string }[];
      if (!runs.length) return [];
      k.db.write((tx) => {
        for (const { id } of runs) {
          deps.approvals.cancel({ runId: id }, 'kill_switch', tx);
          deps.engine.transitions.apply(id, 'kill', 'system', {}, tx);
          tx.afterCommit(() => deps.engine.ctx.driver()?.abort(id, 'kill'));
        }
      });
      for (const session of new Set(runs.map((run) => run.session)))
        deps.jobs.killForSession(session);
      return runs.map(({ id }) => id);
    },
    /** Of those, the ones that nobody has resumed or stopped yet. */
    still: (ids: readonly string[]) => paused.all(JSON.stringify(ids)) as string[],
  };
}
