import type { Db } from '../../db';

interface Edge {
  conversationId: string;
  seed: string;
  parentId: string | null;
  parentSeq: number | null;
}
const HANDOFF_TAIL = 6;

/** L07 §5.13 counts visible messages across predecessor sessions, before tool expansion. */
export function historyWindows<T>(db: Db, read: (id: string, end: number, limit: number) => T[]) {
  const edge = db.conn.prepare<
    [string],
    Edge
  >(`select conversation_id conversationId,seed,parent_seq parentSeq,
     case seed when 'handoff' then predecessor_session_id when 'inherit' then parent_session_id end parentId
     from sessions where id=?`);
  return (initial: string) => {
    const seen = new Set<string>(),
      batches: { session: string; rows: T[] }[] = [];
    let session = initial,
      end = Number.MAX_SAFE_INTEGER,
      limit = -1;
    const owner = edge.get(initial)?.conversationId;
    while (session && limit !== 0 && !seen.has(session)) {
      seen.add(session);
      const link = edge.get(session);
      if (!link || link.conversationId !== owner) break;
      const rows = read(session, end, limit);
      if (rows.length) batches.push({ session, rows });
      if (
        !link.parentId ||
        link.parentSeq === null ||
        !Number.isSafeInteger(link.parentSeq) ||
        link.parentSeq < 0
      )
        break;
      if (limit >= 0) limit -= rows.length;
      else if (link.seed === 'handoff') limit = HANDOFF_TAIL;
      session = link.parentId;
      end = link.parentSeq;
    }
    return batches.reverse();
  };
}
