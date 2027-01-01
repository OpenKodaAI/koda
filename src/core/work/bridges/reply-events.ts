import type { WorkEvents } from '../../db';
import { bridgeThread } from '../../engine';
import type { Clock } from '../../kernel';

/** Written with the cursor of the event, so a reply is neither lost nor taken twice. */
export function takeReplies(
  events: WorkEvents,
  clock: Clock,
  wake: (accountId: string) => void,
): void {
  events.consume({
    name: 'bridge-replies',
    events: ['run.completed'],
    handle({ payload: { runId } }, tx) {
      const found = tx.conn
        .prepare(
          `with recursive chain (id, before) as (
                 select id, retry_of_run_id from runs where id = ?
                 union select r.id, r.retry_of_run_id from chain join runs r on r.id = chain.before)
               select d.thread_key as key, d.delivery_id as replyTo,
                   (select id from messages where run_id = ? and author_kind = 'agent'
                      and status = 'complete' order by ord desc limit 1) as messageId
                 from chain join engine_external_deliveries d on d.run_id = chain.id
                 join conversations c on c.id = d.conversation_id
                where c.external_thread_key = d.thread_key and c.origin = 'bridge' limit 1`,
        )
        .get(runId, runId) as
        { key: string; replyTo: string; messageId: string | null } | undefined;
      const thread = found && bridgeThread(found.key);
      if (!thread || found.messageId === null) return;
      tx.conn
        .prepare(
          `insert into bridge_replies (run_id, account_id, chat_id, external_user_id, reply_to,
                 message_id, created_at) values (?, ?, ?, ?, ?, ?, ?) on conflict do nothing`,
        )
        .run(
          runId,
          thread.accountId,
          thread.chatId,
          thread.senderId,
          found.replyTo,
          found.messageId,
          clock.now(),
        );
      tx.afterCommit(() => wake(thread.accountId));
    },
  });
}
