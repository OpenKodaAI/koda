import type { Db } from '../../db';

/**
 * L06 §5.19 / L25 §2.1 message documents: the conversation title, the joined text blocks (never
 * tool output), the conversation as parent, `hidden` from the conversation. A deleted, superseded
 * or purged message has none. Shaped as L25's `SearchSource` (registered in compose, S2).
 *
 * The change feed names a message's conversation, never the message (`conversations` rows; there
 * is no `messages` collection, L01 §5.8), so the source has no topic of its own: a `conversations`
 * row re-reads, as `dependents`, the messages of that conversation changed since the last row it
 * answered: every projected change of a message moves its `last_seq` (the log's per-session seq),
 * so a mark per session kept in memory says what is new. The first row of a conversation after a
 * restart asks the index which messages it has, because a long conversation would be read and
 * written whole otherwise (R5505). A deleted conversation's documents go with it (search removes
 * the children of a removed parent).
 */
export interface MessageSearchDocument {
  title: string;
  body: string;
  keywords: string;
  parentId: string | null;
  hidden: boolean;
  updatedAt: number;
}

/** The times of the documents that the index has below a parent (`IndexedTimes` of L25). */
type IndexedTimes = (parentId: string) => ReadonlyMap<string, number>;

interface ChangedRow {
  id: string;
  at: number;
  /** It has no document any more. */
  gone: number;
}

export function messageSearchSource(db: Pick<Db, 'conn'>) {
  const row = db.conn.prepare(
    `select m.text, m.conversation_id, m.updated_at, c.hidden, c.title
       from messages m join conversations c on c.id = m.conversation_id
      where m.id = ? and m.status not in ('deleted', 'superseded') and c.deleted_at is null`,
  );
  const ids = db.conn
    .prepare(
      `select m.id from messages m join conversations c on c.id = m.conversation_id
        where m.status not in ('deleted', 'superseded') and c.deleted_at is null
          and m.author_kind <> 'system' order by m.id`,
    )
    .pluck();
  const sessions = db.conn.prepare('select id, last_seq from sessions where conversation_id = ?');
  const changed = db.conn.prepare(
    `select id, updated_at as at, status in ('deleted', 'superseded') or text = '' as gone
       from messages where session_id = ? and last_seq > ? and author_kind <> 'system'`,
  );
  /** For each session, the seq up to which its messages were answered. */
  const marks = new Map<string, number>();
  return {
    kind: 'message' as const,
    topic: null,
    dependents(topic: string, conversationId: string, indexed?: IndexedTimes): string[] {
      if (topic !== 'conversations') return [];
      let known: ReturnType<IndexedTimes> | undefined;
      const found: string[] = [];
      for (const session of sessions.all(conversationId) as { id: string; last_seq: number }[]) {
        const mark = marks.get(session.id);
        if (mark === session.last_seq) continue;
        marks.set(session.id, session.last_seq);
        const rows = changed.all(session.id, mark ?? 0) as ChangedRow[];
        if (mark === undefined && indexed && rows.length > 0) known ??= indexed(conversationId);
        for (const { id, at, gone } of rows)
          if (mark !== undefined || !known || (known.has(id) ? known.get(id) !== at : !gone))
            found.push(id);
      }
      return found;
    },
    document(entityId: string): MessageSearchDocument | null {
      const found = row.get(entityId) as
        | {
            text: string;
            title: string;
            conversation_id: string;
            updated_at: number;
            hidden: number;
          }
        | undefined;
      if (!found || found.text.length === 0) return null;
      return {
        title: found.title,
        body: found.text,
        keywords: '',
        parentId: found.conversation_id,
        hidden: found.hidden === 1,
        updatedAt: found.updated_at,
      };
    },
    entityIds: () => ids.all() as string[],
  };
}
