import type { WriteTx } from '../../db';

/** L06 §5.8. Pending runs move on a handoff, while their original triggers remain in place. */
export function triggerSession(
  db: Pick<WriteTx, 'conn'>,
  sessionId: string,
  messageId: string,
): string | undefined {
  return db.conn
    .prepare(
      `
    with recursive lineage(id,through) as (
      select id,last_seq from sessions where id=? and status='active'
      union
      select parent.id,child.parent_seq from lineage l
        join sessions child on child.id=l.id and l.through>0 and child.seed='handoff' and child.parent_seq is not null
        join sessions parent on parent.id=child.predecessor_session_id
          and parent.conversation_id=child.conversation_id and parent.status='closed'
    )
    select m.session_id from messages m join lineage l on l.id=m.session_id
      join sessions s on s.id=m.session_id and s.conversation_id=m.conversation_id
      where m.id=? and m.branch='current' and m.status='complete' and m.first_seq<=l.through
  `,
    )
    .pluck()
    .get(sessionId, messageId) as string | undefined;
}
