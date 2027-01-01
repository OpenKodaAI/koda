import type { Db } from '../../db';

/**
 * Whether a run on a host may still have something done here (L24b §3.2, §5.20). A yes can come long
 * after the question, so this is read again in the transaction that begins the call. A stop counts
 * from the moment that a person asked for it, whatever the host has heard of it, and a kill switch
 * from the moment that this desktop knows of it, here or on the host.
 */
const SERVED = `select 1 from host_runs h
    join sessions s on s.id = h.session_id and s.sync_state is not 'detached'
    join host_runs root on root.run_id = h.root_run_id and root.host_id = h.host_id
    join runs r on r.id = root.run_id
  where h.run_id = @runId and h.host_id = @hostId and h.state = 'accepted'
    and h.pending_control is null and root.pending_control is null
    and root.state <> 'tombstoned' and r.status <> 'cancelled'`;

export function createStanding(db: Pick<Db, 'conn'>, killed: (hostId: string) => boolean) {
  const find = db.conn.prepare(SERVED);
  return ({ runId, hostId }: { runId: string; hostId: string }): boolean =>
    !killed(hostId) && find.get({ runId, hostId }) !== undefined;
}
