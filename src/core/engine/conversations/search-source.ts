import type { SearchSource } from '../../search/ports';
import type { ConversationsContext } from './context';

/**
 * L06's `SearchSource.document` for conversations (L06 §5.19, L25 §2.1): title (`#title` for a
 * channel), no body, keywords = tag and member names, `hidden` as stored,
 * `updatedAt` = last activity. A deleted or purged conversation has no document. Message
 * documents arrive with messages (M3).
 */
export function conversationSearchSource(ctx: ConversationsContext): SearchSource {
  const ids = ctx.db.conn
    .prepare('select id from conversations where deleted_at is null order by id')
    .pluck();
  const withAgent = ctx.db.conn
    .prepare(
      `select id from conversations where deleted_at is null and (lead_agent_id = @agent or exists (
         select 1 from conversation_members m
          where m.conversation_id = conversations.id and m.agent_id = @agent))`,
    )
    .pluck();
  const membersOf = ctx.db.conn
    .prepare(
      'select agent_id from conversation_members where conversation_id = ? order by position',
    )
    .pluck();
  return {
    kind: 'conversation',
    topic: 'conversations',
    document(entityId) {
      const row = ctx.find(entityId);
      if (!row) return null;
      const members = membersOf.all(entityId) as string[];
      const ids = new Set(row.lead_agent_id ? [row.lead_agent_id, ...members] : members);
      const names = [...ids].map((id) => ctx.directory.get(id)?.name);
      const keywords = [row.tag, ...names].filter((word): word is string => !!word);
      return {
        title: row.kind === 'channel' ? `#${row.title}` : row.title,
        body: '',
        keywords: keywords.join(' '),
        parentId: null,
        hidden: row.hidden === 1,
        updatedAt: row.last_message_at ?? row.updated_at,
      };
    },
    entityIds: () => ids.all() as string[],
    // A member's name is a keyword: an `agents` row (a rename) re-reads its conversations.
    dependents: (topic, entityId) =>
      topic === 'agents' ? (withAgent.all({ agent: entityId }) as string[]) : [],
  };
}
