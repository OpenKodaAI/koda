import type { Db } from '../../db';

/** Which model of its chain a run is at: 0 is its own, n the n-th fallback (L21 §2.1). */
export function fallbackHopOf(db: Db, runId: string): number {
  return db.conn
    .prepare("select count(*) from session_events where run_id = ? and type = 'model.fallback'")
    .pluck()
    .get(runId) as number;
}
