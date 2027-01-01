import type { EventPayload } from '@koda/contracts/events';
import { publishEvent, type WriteTx } from '../../db';
import { toIso } from '../../kernel';
import type { EventIntakeDeps, EventResource } from './ports';
import { resourceKey } from './rows';

/** What a person sees of the intake: its `sync_jobs` row and its failures (L18 §5.7.5). */

const HALF_HOUR = 30 * 60_000;
const DAY = 24 * 3_600_000;
const FAILING = 'intake.failing';

interface Failure {
  since: number;
  code: string;
  reportedAt: number | null;
}
type Path = 'poll' | 'webhook';

export function createJobs(deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'publisher' | 'meta'>) {
  const { clock, publisher, meta } = deps;
  type JobId = EventPayload<'sync_job.changed'>['id'];
  const jobId = (accountId: string) => `integration-events:${accountId}`;
  const changed = (tx: WriteTx, id: string) =>
    publishEvent(publisher, tx, 'sync_job.changed', 'system', { id: id as JobId });

  const failures = () => ({
    ...(meta.get(FAILING) as unknown as Record<string, Failure> | undefined),
  });
  const keep = (tx: WriteTx, all: Record<string, Failure>) =>
    meta.set(tx, FAILING, all as unknown as Parameters<typeof meta.set>[2]);
  const keyOf = (path: Path, resource: EventResource) => `${path}:${resourceKey(resource)}`;
  const about = ({ source, accountId, resource }: EventResource, path: Path) => ({
    source,
    accountId: accountId as EventPayload<'integration.events_failing'>['accountId'],
    resource,
    path,
  });

  function nextDue(tx: WriteTx, accountId: string): number | null {
    return tx.conn
      .prepare('select min(next_poll_at) from event_polls where account_id = ?')
      .pluck()
      .get(accountId) as number | null;
  }

  return {
    /** A Core that stopped during a poll left its row behind. */
    reset(tx: WriteTx): void {
      tx.conn
        .prepare(
          "update sync_jobs set state = 'idle' where kind = 'integration-events' and state = 'running'",
        )
        .run();
    },
    /** Rows for the accounts that have something to watch, and for no other. */
    sync(tx: WriteTx, accountIds: ReadonlySet<string>): void {
      const kept = tx.conn
        .prepare("select target_id from sync_jobs where kind = 'integration-events'")
        .pluck()
        .all() as string[];
      for (const id of kept) {
        if (accountIds.has(id)) continue;
        tx.conn.prepare('delete from sync_jobs where id = ?').run(jobId(id));
        changed(tx, jobId(id));
      }
      for (const id of accountIds) {
        if (kept.includes(id)) continue;
        tx.conn
          .prepare(
            `insert into sync_jobs (id, kind, target_id, next_due_at)
             values (?, 'integration-events', ?, ?)`,
          )
          .run(jobId(id), id, nextDue(tx, id));
        changed(tx, jobId(id));
      }
    },
    running(tx: WriteTx, accountId: string): void {
      const ran = tx.conn
        .prepare("update sync_jobs set state = 'running', last_started_at = ? where id = ?")
        .run(clock.now(), jobId(accountId));
      if (ran.changes > 0) changed(tx, jobId(accountId));
    },
    ended(
      tx: WriteTx,
      accountId: string,
      failure: { code: string; network: boolean } | null,
    ): void {
      const ran = tx.conn
        .prepare(
          `update sync_jobs set state = ?, last_error = ?, network_error = ?,
             last_success_at = coalesce(?, last_success_at), next_due_at = ? where id = ?`,
        )
        .run(
          failure ? 'failing' : 'idle',
          failure?.code ?? null,
          Number(failure?.network ?? false),
          failure ? null : clock.now(),
          nextDue(tx, accountId),
          jobId(accountId),
        );
      if (ran.changes > 0) changed(tx, jobId(accountId));
    },
    /** A poll tells after 30 minutes, a subscription at once. Both once a day for a resource. */
    failing(tx: WriteTx, resource: EventResource, path: Path, code: string): void {
      const now = clock.now();
      const all = failures();
      const key = keyOf(path, resource);
      const before = all[key] ?? { since: now, code, reportedAt: null };
      const due = path === 'webhook' || now - before.since >= HALF_HOUR;
      const again = before.reportedAt === null || now - before.reportedAt >= DAY;
      const report = due && again;
      if (report)
        publishEvent(publisher, tx, 'integration.events_failing', 'system', {
          ...about(resource, path),
          code,
          since: toIso(before.since),
        });
      keep(tx, {
        ...all,
        [key]: { ...before, code, reportedAt: report ? now : before.reportedAt },
      });
    },
    recovered(tx: WriteTx, resource: EventResource, path: Path): void {
      const { [keyOf(path, resource)]: before, ...rest } = failures();
      if (!before) return;
      keep(tx, rest);
      if (before.reportedAt !== null)
        publishEvent(
          publisher,
          tx,
          'integration.events_recovered',
          'system',
          about(resource, path),
        );
    },
    /** Nobody watches it any more. */
    forget(tx: WriteTx, resource: EventResource): void {
      const all = failures();
      const poll = keyOf('poll', resource);
      const webhook = keyOf('webhook', resource);
      if (!(poll in all) && !(webhook in all)) return;
      const { [poll]: _poll, [webhook]: _webhook, ...rest } = all;
      keep(tx, rest);
    },
  };
}

export type Jobs = ReturnType<typeof createJobs>;
