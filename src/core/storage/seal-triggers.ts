import type Database from 'better-sqlite3';
import type { ImportReport } from '@koda/contracts/entities/storage';

/**
 * Sealing step 4 of L02 §4.4 and the automation rows of `import.sanitize` (§5.10; L18 §5.2 "Restore
 * and import"): a replaced database fires nothing for the time it was elsewhere. In SQL here because
 * storage never imports the automations. Each statement runs only when its table exists.
 */

type Item = ImportReport['disabled'][number];

/** The `kernel_meta` key of the intake: stored events that still wait for their automations. */
const WAITING_EVENTS = 'intake.waiting';
/** The `kernel_meta` key of `task-runs`: a comment up to this event starts no agent by itself. */
const TASKS_REPLACED = 'task-runs.replacedAt';

export function sealTriggers(
  conn: Database.Database,
  has: (table: string) => boolean,
  { source, now }: { source: 'restore' | 'import'; now: number },
): Item[] {
  const items: Item[] = [];
  const ids = (sql: string, ...values: unknown[]) =>
    conn
      .prepare(sql)
      .pluck()
      .all(...values) as string[];
  const add = (kind: string, labelKey: string, rows: readonly string[]) => {
    for (const id of rows) items.push({ kind, id, labelKey });
  };

  /** What waits for a tracker may have arrived after the copy was made (L17 §4.5, §4.6). */
  function sealTaskSync(): void {
    if (source === 'restore') {
      // `attempts` makes the sync look for the comment before it sends it. A second open value of a
      // field stays `pending`: the read before each write is enough for a field.
      conn.exec(
        `update task_sync_outbox as o set state = 'sending', attempts = max(attempts, 1)
          where state = 'pending' and (field = 'comment' or not exists (
            select 1 from task_sync_outbox b
              where b.task_id = o.task_id and b.field = o.field and b.state = 'sending'))`,
      );
      return;
    }
    const open = "state in ('awaiting-user', 'pending', 'sending', 'conflict')";
    conn.exec(
      `update task_events set push_state = 'koda-only' where id in (
         select json_extract(value, '$.eventId') from task_sync_outbox
           where field = 'comment' and ${open})`,
    );
    conn.exec(`update task_sync_outbox set state = 'dropped' where ${open}`);
    conn.exec(
      `update tasks set external_hashes = json_remove(external_hashes, '$.unsent')
        where external_link_id is not null and external_hashes is not null`,
    );
    add(
      'task_source_links',
      'storage.import.task_source_paused',
      ids(
        `update task_source_links set state = 'paused', paused_reason = 'import', two_way = 0
          returning id`,
      ),
    );
  }

  if (has('automations')) {
    // Without a next occurrence, the first scan after the boot computes it from the watermark.
    conn.prepare('update automations set last_scheduled_at = ?, next_run_at = null').run(now);
    if (source === 'import')
      add(
        'automations',
        'storage.import.automation_paused',
        ids(
          `update automations set enabled = 0, paused_reason = 'import', paused_on = null,
             runs_on_host = 0 returning id`,
        ),
      );
  }
  if (has('automation_runs'))
    add(
      'automation_runs',
      'storage.import.work_cancelled',
      ids(
        `update automation_runs set status = 'cancelled', ended_at = ?
          where status in ('queued', 'prechecking', 'running') returning id`,
        now,
      ),
    );
  if (has('event_polls'))
    // The first poll after the boot stores a new position and fires nothing (§5.7.2).
    conn.exec(
      'update event_polls set etag = null, last_modified = null, watermark = null, cursor = null',
    );
  if (has('event_subscriptions')) {
    if (source === 'import')
      add(
        'event_subscriptions',
        'storage.import.subscription_removed',
        ids('delete from event_subscriptions returning id'),
      );
    else conn.exec("update event_subscriptions set state = 'pending'");
  }
  if (has('task_sync_outbox')) sealTaskSync();
  if (has('sync_jobs')) conn.exec('delete from sync_jobs');
  // A message, a reply or a position from before the replacement belongs to chats that went on without it.
  for (const table of ['bridge_replies', 'bridge_inbox', 'bridge_cursors'])
    if (has(table)) conn.exec(`delete from ${table}`);
  if (source === 'import' && has('bridge_pairings'))
    add(
      'integration_accounts',
      'storage.import.bridge_pair_again',
      ids(
        `select id from integration_accounts
          where integration_id in ('telegram', 'discord', 'whatsapp') order by id`,
      ),
    );
  // Events that no automation has seen yet are over as well.
  conn.prepare('delete from kernel_meta where key = ?').run(WAITING_EVENTS);
  if (has('event_cursors')) {
    conn
      .prepare(
        `update event_cursors set last_seq = (select coalesce(max(seq), 0) from events),
           updated_at = ? where consumer = 'triggers'`,
      )
      .run(now);
    // No event says that the runs of the source ended here. Without a position the consumer reads
    // how each run of a task stands (L17 §4.3).
    conn.exec("delete from event_cursors where consumer = 'task-runs'");
    conn
      .prepare(
        `insert into kernel_meta (key, value, updated_at)
         select ?, coalesce(max(seq), 0), ? from events where true
         on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(TASKS_REPLACED, now);
  }
  return items;
}
