import type { EventPayload } from '@koda/contracts/events';
import { publishEvent, type WriteTx } from '../../db';
import type { SyncCtx } from './context';
import type { LinkRow } from './links';

/** The `sync_jobs` rows of links that push or that read by themselves (L17 §5.10.5, L22 §5.6). */

export const jobId = (linkId: string): string => `task-sync:${linkId}`;
export const hasJob = (link: Pick<LinkRow, 'two_way' | 'transport'>): boolean =>
  link.two_way || link.transport === 'mcp';

export interface JobEnd {
  /** Absent: it went well. */
  error?: { code: string; network: boolean } | undefined;
  nextDueAt: number | null;
}

export function createJobs(ctx: Pick<SyncCtx, 'clock' | 'publisher'>) {
  const changed = (tx: WriteTx, linkId: string) =>
    publishEvent(ctx.publisher, tx, 'sync_job.changed', 'system', {
      id: jobId(linkId) as EventPayload<'sync_job.changed'>['id'],
    });
  return {
    /** Gives the link its row, or takes it away. */
    fit(tx: WriteTx, link: LinkRow): void {
      if (!hasJob(link)) {
        this.remove(tx, link.id);
        return;
      }
      const made = tx.conn
        .prepare(
          `insert into sync_jobs (id, kind, target_id) values (?, 'task-sync', ?)
           on conflict (id) do nothing`,
        )
        .run(jobId(link.id), link.id);
      if (made.changes > 0) changed(tx, link.id);
    },
    remove(tx: WriteTx, linkId: string): void {
      const gone = tx.conn.prepare('delete from sync_jobs where id = ?').run(jobId(linkId));
      if (gone.changes > 0) changed(tx, linkId);
    },
    /** A Core that stopped while it worked left its rows behind. */
    reset(tx: WriteTx): void {
      tx.conn
        .prepare(
          "update sync_jobs set state = 'idle' where kind = 'task-sync' and state = 'running'",
        )
        .run();
    },
    running(tx: WriteTx, linkId: string): void {
      const ran = tx.conn
        .prepare("update sync_jobs set state = 'running', last_started_at = ? where id = ?")
        .run(ctx.clock.now(), jobId(linkId));
      if (ran.changes > 0) changed(tx, linkId);
    },
    ended(tx: WriteTx, linkId: string, { error, nextDueAt }: JobEnd): void {
      const ran = tx.conn
        .prepare(
          `update sync_jobs set state = ?, last_error = ?, network_error = ?,
             last_success_at = coalesce(?, last_success_at), next_due_at = ? where id = ?`,
        )
        .run(
          error ? 'failing' : 'idle',
          error?.code ?? null,
          Number(error?.network ?? false),
          error ? null : ctx.clock.now(),
          nextDueAt,
          jobId(linkId),
        );
      if (ran.changes > 0) changed(tx, linkId);
    },
  };
}
export type Jobs = ReturnType<typeof createJobs>;
