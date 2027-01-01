import type { Db } from '../../db';
import { cut } from './worker-rows';

/**
 * The handoff summary of a session (L19 §5.4, §5.7): its last messages as text, without a model
 * call, so a worker can start inside the transaction that asked for it.
 */

const HANDOFF_MAX = 8_000;
const MESSAGES = 8;

export function handoffOf(db: Pick<Db, 'conn'>, sessionId: string): string | null {
  const rows = db.conn
    .prepare(
      `select m.text, coalesce(a.name, case m.author_kind when 'user' then 'User' else 'Koda' end) as name
         from messages m left join agents a on a.id = m.author_agent_id
        where m.session_id = ? and m.branch = 'current' and trim(m.text) <> '' and m.notice is null
          and m.status not in ('deleted', 'superseded') order by m.ord desc limit ?`,
    )
    .all(sessionId, MESSAGES) as { text: string; name: string }[];
  // The newest messages matter most, so an over-long excerpt loses the oldest ones.
  const kept: string[] = [];
  let used = 0;
  for (const { name, text } of rows) {
    const line = `[${name}]: ${text}`;
    const room = HANDOFF_MAX - used;
    if (room <= 0) break;
    kept.unshift(cut(line, room));
    used += Math.min(line.length, room) + 2;
  }
  return kept.length === 0 ? null : cut(kept.join('\n\n'), HANDOFF_MAX);
}
