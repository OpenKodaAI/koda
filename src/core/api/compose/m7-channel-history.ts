import { createHash } from 'node:crypto';
import type { HistoryEntry } from '../../context';
import type { Db } from '../../db';
import { CHANNEL_TURN } from '../../engine';
import { wrapUntrusted } from '../../tools';

/**
 * A conversation of several agents as one of them reads it (L07 §5.1, L19 §5.8): only its own
 * messages are its own turns. What another agent said is attributed text without its tool calls,
 * and another agent's turn context, with its memory, is never replayed.
 */

interface Row {
  id: string;
  author_kind: string;
  author_agent_id: string | null;
  run_id: string | null;
  text: string;
  /** What another run left here: `{ runId, taint }` (L06 §5.10). */
  delivered: string | null;
}
type Attributed = Omit<Extract<HistoryEntry, { kind: 'user' }>, 'status' | 'branch'>;

export interface HistoryView {
  /** Set for a message of another agent; `left out` when this agent reads it elsewhere or not. */
  attributed(row: Row): Attributed | 'left out' | undefined;
  runOf(messageId: string): string | null;
  textOf(row: Row): string;
}

export function channelHistory(db: Db) {
  const several = db.conn
    .prepare(
      `select c.kind = 'channel' or (select count(*) from conversation_members m
                                      where m.conversation_id = c.id) > 1
         from sessions s join conversations c on c.id = s.conversation_id where s.id = ?`,
    )
    .pluck();
  const firstRun = db.conn
    .prepare('select id from runs where input_message_id = ? order by queue_ord limit 1')
    .pluck();
  const ownRun = db.conn
    .prepare(
      `select id from runs where input_message_id = ? and agent_id = ? order by queue_ord limit 1`,
    )
    .pluck();
  const nameOf = db.conn.prepare('select name from agents where id = ?').pluck();
  /** Prose only: cards and tool blocks of another agent are not part of what it said. */
  const prose = db.conn
    .prepare(
      `select coalesce(group_concat(json_extract(b.value, '$.markdown'), char(10)), '')
         from messages m, json_each(m.blocks) b
        where m.id = ? and json_extract(b.value, '$.type') = 'text'`,
    )
    .pluck();
  /** A post made by a tool call of a run in this session: the call and its result say it already. */
  const posted = db.conn
    .prepare(
      `select 1 from messages m join runs r on r.session_id = m.session_id
        where m.id = ? and r.id = json_extract(?, '$.runId')`,
    )
    .pluck();
  const envelopeOf = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 16);

  return (sessionId: string, reader: string | undefined): HistoryView => {
    const shared = reader !== undefined && several.get(sessionId) === 1;
    const textOf = (row: Row) =>
      row.author_kind === 'system' && row.text === '' ? CHANNEL_TURN : row.text;
    if (!shared)
      return {
        attributed: () => undefined,
        runOf: (id) => (firstRun.get(id) as string | undefined) ?? null,
        textOf,
      };
    return {
      runOf: (id) => (ownRun.get(id, reader) as string | undefined) ?? null,
      textOf,
      attributed(row) {
        if (row.author_kind !== 'agent') return undefined;
        if (row.author_agent_id === reader)
          return row.delivered && posted.get(row.id, row.delivered) ? 'left out' : undefined;
        const said = prose.get(row.id) as string;
        if (said.trim() === '') return 'left out';
        const name = row.author_agent_id ? nameOf.get(row.author_agent_id) : undefined;
        return {
          kind: 'user',
          messageId: row.id,
          triggeredRunId: null,
          text: wrapUntrusted(said, {
            id: envelopeOf(row.id),
            source: `message:${row.id}`,
            origin: null,
          }),
          authorLabel: (typeof name === 'string' ? name : 'Agent').replace(/[\r\n\]<>]/g, ' '),
          deliveredBy: null,
        };
      },
    };
  };
}
