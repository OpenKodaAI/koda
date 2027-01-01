import type { EventPayload } from '@koda/contracts/events';
import { publishEvent, type WriteTx } from '../../db';
import type { HostRunsDeps } from './ports';

/** The row of the status bar for the copy of what happens on a host (L22 §5.6, L24b §5.16). */
export const logJob = (hostId: string): string => `host-log:${hostId}`;

export function createLogJobs({ clock, publisher }: Pick<HostRunsDeps, 'clock' | 'publisher'>) {
  const changed = (tx: WriteTx, hostId: string) =>
    publishEvent(publisher, tx, 'sync_job.changed', 'system', {
      id: logJob(hostId) as EventPayload<'sync_job.changed'>['id'],
    });
  return {
    running(tx: WriteTx, hostId: string): void {
      tx.conn
        .prepare(
          `insert into sync_jobs (id, kind, target_id, state, last_started_at)
           values (@id, 'host-log', @hostId, 'running', @at)
           on conflict (id) do update set state = 'running', last_started_at = @at`,
        )
        .run({ id: logJob(hostId), hostId, at: clock.now() });
      changed(tx, hostId);
    },
    /** Everything that the host had is here. */
    done(tx: WriteTx, hostId: string): void {
      const ran = tx.conn
        .prepare(
          `update sync_jobs set state = 'idle', last_error = null, last_success_at = ?
            where id = ?`,
        )
        .run(clock.now(), logJob(hostId));
      if (ran.changes > 0) changed(tx, hostId);
    },
    /** Without a code only the link ended. A host that is switched off is no failure of the copy. */
    stopped(tx: WriteTx, hostId: string, code: string | null): void {
      const ran = tx.conn
        .prepare(
          `update sync_jobs set state = ?, last_error = ? where id = ? and state = 'running'`,
        )
        .run(code === null ? 'idle' : 'failing', code, logJob(hostId));
      if (ran.changes > 0) changed(tx, hostId);
    },
    /** A Core that stopped while it worked left its rows behind. */
    reset(tx: WriteTx): void {
      tx.conn
        .prepare(
          "update sync_jobs set state = 'idle' where kind = 'host-log' and state = 'running'",
        )
        .run();
    },
    remove(tx: WriteTx, hostId: string): void {
      const gone = tx.conn.prepare('delete from sync_jobs where id = ?').run(logJob(hostId));
      if (gone.changes > 0) changed(tx, hostId);
    },
  };
}
export type LogJobs = ReturnType<typeof createLogJobs>;
