import type { Db } from '../../db';
import { readSession, transcriptHead } from './sessions';

/** The active session and the sessions its transcript continues, newest first. */
export function transcriptSessions(db: Pick<Db, 'conn'>, conversationId: string): string[] {
  const out: string[] = [];
  let session = transcriptHead(db, conversationId);
  while (session && !out.includes(session.id)) {
    out.push(session.id);
    const next =
      session.seed === 'inherit'
        ? session.parent_session_id
        : session.seed === 'handoff'
          ? session.predecessor_session_id
          : null;
    session = next ? readSession(db, next) : undefined;
  }
  return out;
}
