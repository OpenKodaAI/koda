import type { Db } from '../../db';

export interface Mirror {
  id: string;
  conversation_id: string;
  host_id: string;
  sync_state: 'behind' | 'live' | 'detached';
  last_seq: number;
  status: 'active' | 'closed';
}

/** The session when its log is a copy of the log of a host. */
export function readMirror(db: Pick<Db, 'conn'>, sessionId: string): Mirror | undefined {
  return db.conn
    .prepare(
      `select id, conversation_id, host_id, sync_state, last_seq, status from sessions
        where id = ? and host_id is not null and sync_state is not null`,
    )
    .get(sessionId) as Mirror | undefined;
}

/** The mirror a run belongs to. */
export function mirrorOfRun(db: Pick<Db, 'conn'>, runId: string): Mirror | undefined {
  const session = db.conn.prepare('select session_id from runs where id = ?').pluck().get(runId);
  return typeof session === 'string' ? readMirror(db, session) : undefined;
}

/** What the runs of a mirror are left out of: the scheduler, the slots, the boot and the quit. */
export const OWN_RUNS_SQL = `not exists (select 1 from sessions mirror
  where mirror.id = r.session_id and mirror.sync_state is not null)`;
