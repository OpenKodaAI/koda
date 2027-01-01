import type { Db } from '../../db';

/** Reads of `conversation_members` (L19 §2.1). The order is that of the header and `@everyone`. */

export interface MemberRow {
  agent_id: string;
  role: 'lead' | 'member';
  position: number;
}

export function membersOf(db: Pick<Db, 'conn'>, conversationId: string): MemberRow[] {
  return db.conn
    .prepare(
      `select agent_id, role, position from conversation_members
        where conversation_id = ? order by position, joined_at, agent_id`,
    )
    .all(conversationId) as MemberRow[];
}

export function isMember(db: Pick<Db, 'conn'>, conversationId: string, agentId: string): boolean {
  return (
    db.conn
      .prepare('select 1 from conversation_members where conversation_id = ? and agent_id = ?')
      .get(conversationId, agentId) !== undefined
  );
}
