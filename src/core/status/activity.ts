import type { Activity } from '@koda/contracts/host-bridge';
import type { Db } from '../db';

/**
 * L01 §5.5 `Activity` from the run table: the tray, `system.activity` and the quit gate read it.
 * Live terminals and live computer sessions participate in the quit decision. A run on a host is
 * counted on its own, because a quit does not end it (R5623). Compose adds the terms of the remote
 * server (L24 §5.11).
 */
export function createRunActivity(deps: {
  db: Pick<Db, 'conn'>;
  activeTerminals?: () => number;
  activeComputerUse?: () => boolean;
  /** The person wants the computer awake for as long as Koda is open (L01 §5.6). */
  keepAwake?: () => boolean;
  /** This computer hears now what the host does. */
  linked?: (hostId: string) => boolean;
}): () => Activity {
  const { conn } = deps.db;
  const counts = conn.prepare(
    `select coalesce(sum(status = 'running'
              and not exists (select 1 from host_runs where run_id = runs.id)), 0) as running,
            coalesce(sum(status in ('waiting_approval', 'waiting_input')), 0) as waiting,
            coalesce(sum(status = 'queued'), 0) as queued,
            coalesce(sum(status = 'held'), 0) as held
       from runs where status in ('queued', 'running', 'waiting_approval', 'waiting_input', 'held')`,
  );
  const onHosts = conn.prepare(
    `select h.host_id as hostId, count(*) as runs
       from host_runs h join runs r on r.id = h.run_id where r.status = 'running' group by h.host_id`,
  );
  const enabled = conn.prepare('select exists (select 1 from automations where enabled = 1)');
  const automationsEnabled = enabled.pluck();
  return () => {
    const activeComputerUse = deps.activeComputerUse?.() ?? false;
    const hostRuns = (onHosts.all() as { hostId: string; runs: number }[])
      .filter(({ hostId }) => deps.linked?.(hostId))
      .reduce((sum, { runs }) => sum + runs, 0);
    const row = counts.get() as { running: number; waiting: number; queued: number; held: number };
    return {
      runningRuns: row.running,
      waitingRuns: row.waiting,
      queuedRuns: row.queued,
      heldRuns: row.held,
      activeTerminals: deps.activeTerminals?.() ?? 0,
      activeComputerUse,
      keepAwake: (deps.keepAwake?.() ?? false) || row.running + hostRuns > 0 || activeComputerUse,
      ...(hostRuns > 0 ? { hostRuns } : {}),
      ...(automationsEnabled.get() === 1 ? { automationsEnabled: true } : {}),
    };
  };
}
