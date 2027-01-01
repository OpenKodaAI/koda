import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { Id } from '@koda/contracts/ids';
import type { HistorySeedV1 } from '@koda/contracts/link/history';
import type { LinkFile } from '@koda/contracts/link/shared';
import type { Db } from '../../db';
import { wrapUntrusted } from '../../tools';
import { channelHistory } from './m7-channel-history';
import { historyWindows } from './runner-history';

/**
 * What was said before the first run of a session on a host (L24b §5.15). The model there reads
 * what a model here would: the words of each message, with the marks of what came from elsewhere.
 * What tools did before stays in the transcript of the desktop.
 */

type Message = HistorySeedV1['messages'][number];
interface Row {
  id: Id<'msg'>;
  ord: number;
  author_kind: string;
  author_agent_id: Id<'agt'> | null;
  run_id: string | null;
  text: string;
  blocks: string;
  imported: number | null;
  delivered: string | null;
}

const Blocks = z.array(z.object({ type: z.string(), markdown: z.string().optional() }));
const Delivery = z.object({ runId: z.string(), taint: z.enum(['clean', 'exposed', 'tainted']) });
/** Longer than any block may be: an envelope adds to a text that was as long as allowed. */
const PIECE = 60_000;
const piecesOf = (text: string) =>
  Array.from({ length: Math.ceil(text.length / PIECE) }, (_, i) =>
    text.slice(i * PIECE, (i + 1) * PIECE),
  );
const envelopeOf = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 16);

export function bundleHistory(db: Db, filesOf: (messageId: string) => LinkFile[]) {
  const shared = channelHistory(db);
  const nameOf = db.conn.prepare('select name from agents where id = ?').pluck();
  const rows = db.conn.prepare(
    `select m.id, m.ord, m.author_kind, m.author_agent_id, m.run_id, m.text, m.blocks, json_extract(e.payload, '$.imported') as imported,
        json_extract(e.payload, '$.deliveredBy') as delivered
       from messages m left join session_events e on e.session_id = m.session_id
        and e.seq = m.first_seq and e.type = 'message.created' and e.message_id = m.id
      where m.session_id = ? and m.branch = 'current'
        and m.status not in ('deleted', 'superseded') and m.last_seq <= ?
        and (m.author_kind <> 'system'
          or exists (select 1 from runs i where i.input_message_id = m.id))
        and not exists (select 1 from runs q where q.input_message_id = m.id
          and q.started_at is null and q.status in ('queued', 'held', 'paused'))
      order by m.ord desc limit ?`,
  );
  const windows = historyWindows(db, (sessionId, end, limit) =>
    (rows.all(sessionId, end, limit) as Row[]).reverse(),
  );

  const wrapped = (row: Row, source: string, text: string) =>
    wrapUntrusted(text, { id: envelopeOf(row.id), source, origin: null });

  /** A result that another run left here is news to this session (L06 §5.10). */
  function delivered(row: Row, text: string): string {
    if (row.delivered === null) return text;
    const name = nameOf.get(row.author_agent_id) as string | undefined;
    const { runId, taint } = Delivery.parse(JSON.parse(row.delivered));
    const said = name ? `[${name}]: ${text}` : text;
    return taint === 'tainted' ? wrapped(row, `run:${runId}`, said) : said;
  }

  function toHistory(row: Row, view: ReturnType<typeof shared>): Message[] {
    const other = view.attributed(row);
    if (other === 'left out') return [];
    const { id, ord, author_agent_id: agentId } = row;
    const words = Blocks.parse(JSON.parse(row.blocks))
      .flatMap(({ type, markdown }) => (type === 'text' && markdown ? [markdown] : []))
      .join('\n');
    const own = !other && agentId !== null && row.delivered === null;
    const plain = own ? words : words || view.textOf(row);
    const text = other
      ? `[${other.authorLabel}]: ${other.text}`
      : row.imported === 1 && plain
        ? wrapped(row, `import:${id}`, plain)
        : delivered(row, plain);
    const files = own ? [] : filesOf(id);
    if (!text && !files.length) return [];
    return [
      {
        ...{ id, ord, author: own ? { kind: 'agent', agentId } : { kind: 'user' } },
        blocks: piecesOf(text).map((markdown) => ({ type: 'text', markdown })),
        ...(files.length ? { files } : {}),
      },
    ];
  }

  return (sessionId: string, agentId: string): HistorySeedV1 => {
    const view = shared(sessionId, agentId);
    return {
      v: 1,
      messages: windows(sessionId).flatMap((window) =>
        window.rows.flatMap((row) => toHistory(row, view)),
      ),
    };
  };
}
