import type { SessionCursor } from '@koda/contracts/entities/message';
import type { SessionEventItem, SessionStreamItem } from '@koda/contracts/entities/session-events';
import type { ConversationLog, StoredMessage } from './sessions';

export function eventsOf(log: ConversationLog, sessionId: string) {
  return sessionId === log.sessionId ? log.events : log.archived.get(sessionId);
}

const content = new Set<SessionEventItem['type']>([
  'message.created',
  'message.block_snapshot',
  'message.block_closed',
  'message.block_updated',
  'message.blocks_discarded',
]);

/** Deleted event bodies must stay unreadable on every cursor. Keep the sequence positions. */
export function scrubMessage(log: ConversationLog, stored: StoredMessage): void {
  const messageId = stored.message.id;
  for (const event of eventsOf(log, stored.sessionId) ?? []) {
    if (content.has(event.type) && event.payload.messageId === messageId)
      event.payload = { messageId, tombstone: true };
  }
}

function tail(events: readonly SessionEventItem[], from: number): SessionEventItem[] {
  return events.slice(from).filter((item) => item.payload.tombstone !== true);
}

/** Capture the replay and its head before yielding, so new activity stays in the live queue. */
export function replay(
  log: ConversationLog,
  head: SessionCursor,
  after?: SessionCursor,
): SessionStreamItem[] {
  if (!after) return [];
  const events = eventsOf(log, after.sessionId);
  if (!events || after.seq > events.length) return [{ kind: 'resync', head }];
  const previous = tail(events, after.seq);
  if (after.sessionId === head.sessionId) return previous;
  return [
    ...previous,
    {
      kind: 'session.switched',
      fromSessionId: after.sessionId,
      toSessionId: head.sessionId,
      reason: log.reason,
    },
    ...tail(log.events, 0),
  ];
}
