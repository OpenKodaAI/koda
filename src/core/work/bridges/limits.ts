import type { Clock } from '../../kernel';
import type { Db } from '../../db';
import type { SettingsRow } from './settings';

/** Per-sender limits (L18 §5.14 rule 6), counted from what the engine already took. */

const HOUR = 3_600_000;

/** Whether one more message of the thread is over the rolling hour or the queue. */
export function overLimit(
  { db, clock }: { db: Db; clock: Clock },
  threadKey: string,
  settings: SettingsRow,
): boolean {
  const nth = db.conn
    .prepare(
      `select m.created_at from engine_external_deliveries d join messages m on m.id = d.message_id
        where d.thread_key = ? order by d.message_id desc limit 1 offset ?`,
    )
    .pluck()
    .get(threadKey, settings.sender_hourly_limit - 1) as number | undefined;
  if (nth !== undefined && nth > clock.now() - HOUR) return true;
  const waiting = db.conn
    .prepare(
      `select count(*) from runs r join conversations c on c.id = r.conversation_id
        where c.external_thread_key = ? and r.status in ('queued', 'held')`,
    )
    .pluck()
    .get(threadKey) as number;
  return waiting >= settings.sender_queue_limit;
}
