import type { WriteTx } from '../../db';

/** A run stays known this long after its end, so what comes late still finds it (L24b §2.4). */
const KEPT_MS = 30 * 24 * 3_600_000;

/**
 * Runs that nothing names any more. A call that a person has to decide about keeps its run, and so
 * does a worker that still owes its result.
 */
const OVER = `select h.run_id from host_runs h
  where h.state in ('ended', 'rejected') and h.pending_control is null
    and max(coalesce(h.ended_at, h.created_at), h.created_at) < @before
    and not exists (select 1 from host_home_calls c where c.host_id = h.host_id
      and (c.run_id = h.run_id or c.root_run_id = h.run_id)
      and c.outcome in ('needs_user', 'pending_approval'))
    and not exists (select 1 from host_delegations d where d.state <> 'delivered'
      and (d.caller_run_id = h.run_id or d.root_run_id = h.run_id))
    and not exists (select 1 from host_runs o where o.run_id <> h.run_id
      and (o.root_run_id = h.run_id or o.grants_run_id = h.run_id)
      and (o.state not in ('ended', 'rejected')
        or max(coalesce(o.ended_at, o.created_at), o.created_at) >= @before))
  limit 500`;

export function pruneHostRuns(
  tx: WriteTx,
  now: number,
  forgetRun: (tx: WriteTx, runId: string) => void,
): void {
  const before = now - KEPT_MS;
  const over = tx.conn.prepare(OVER).pluck().all({ before }) as string[];
  const remove = tx.conn.prepare('delete from host_runs where run_id = ?');
  for (const runId of over) {
    forgetRun(tx, runId);
    remove.run(runId);
  }
  tx.conn
    .prepare("delete from host_delegations where state = 'delivered' and delivered_at < ?")
    .run(before);
}
