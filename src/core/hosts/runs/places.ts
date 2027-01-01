import type { Db } from '../../db';

/**
 * The places of a host (L24b §5.11). A run that waits for its worker there does nothing itself, so
 * the worker takes the place of its caller, as on this computer (L06 §5.4, L19 §5.3). Without that a
 * host with one place would hold the worker for the run that waits for it.
 */
export function createPlaces(db: Db) {
  const counts = db.conn.prepare(
    `with busy as (
       select h.run_id, w.parent_run_id as caller from host_runs h
         left join workers w on w.run_id = h.run_id and w.origin = 'delegate' and w.detached = 0
        where h.host_id = ? and h.state in ('dispatching', 'accepted'))
     select (select count(*) from busy)
       - (select count(distinct b.caller) from busy b where b.caller in (select run_id from busy))`,
  );
  const lends = db.conn.prepare(
    `select 1 from workers w join host_runs h on h.run_id = w.parent_run_id
      where w.run_id = ? and w.origin = 'delegate' and w.detached = 0
        and h.state in ('dispatching', 'accepted') and h.host_id = ?
        and not exists (select 1 from workers o join host_runs b on b.run_id = o.run_id
             where o.parent_run_id = w.parent_run_id and o.run_id <> w.run_id
               and o.origin = 'delegate' and o.detached = 0
               and b.host_id = h.host_id and b.state in ('dispatching', 'accepted'))`,
  );
  /** Whether a run that waits may go now. */
  return (hostId: string, most: number): ((runId: string) => boolean) => {
    const full = (counts.pluck().get(hostId) as number) >= most;
    return (runId) => !full || lends.get(runId, hostId) !== undefined;
  };
}
