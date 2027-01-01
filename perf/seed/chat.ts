import type { openDb } from '../../src/core/db';
import { textOf } from '../../src/core/engine/messages/text';
import type { createContent } from './content';
import { idOf, type SeedSpec } from './spec';

const MINUTE = 60_000;
const BATCH = 5_000;

/** Conversations, one session in each, and their messages. The first one is the long one. */
export function insertChat(
  db: ReturnType<typeof openDb>,
  content: ReturnType<typeof createContent>,
  spec: SeedSpec,
  now: number,
): void {
  const { conn } = db;
  const provider = idOf('prv', 1);
  const conversation = conn.prepare(
    `insert into conversations (id, kind, title, lead_agent_id, model_id, provider_connection_id,
       preview, last_message_id, last_message_at, last_read_ord, created_at, updated_at)
     values (?, 'session', ?, ?, '${provider}:model-1', '${provider}', ?, ?, ?, ?, ?, ?)`,
  );
  const session = conn.prepare(
    `insert into sessions (id, conversation_id, opened_reason, seed, last_seq, created_at)
     values (?, ?, 'new', 'empty', ?, ?)`,
  );
  const activate = conn.prepare('update conversations set active_session_id = ? where id = ?');
  const member = conn.prepare(
    `insert into conversation_members (conversation_id, agent_id, role, joined_at, joined_via,
       joined_by, position) values (?, ?, 'lead', ?, 'created', 'local-desktop', 0)`,
  );
  const message = conn.prepare(
    `insert into messages (id, conversation_id, session_id, ord, author_kind, author_agent_id,
       status, blocks, text, first_seq, last_seq, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, 'complete', ?, ?, ?, ?, ?, ?)`,
  );
  const others = spec.conversations - 1;
  const share = Math.floor((spec.messages - spec.long) / others);
  const extra = spec.messages - spec.long - share * others;

  let id = 0;
  let work: (() => void)[] = [];
  const flush = () => {
    const batch = work;
    work = [];
    db.write(() => batch.forEach((insert) => insert()));
  };
  for (let c = 1; c <= spec.conversations; c++) {
    const count = c === 1 ? spec.long : share + (c - 2 < extra ? 1 : 0);
    const [cnv, ses, agent] = [idOf('cnv', c), idOf('ses', c), idOf('agt', 1 + (c % spec.agents))];
    const last = now - c * 7 * MINUTE;
    const start = last - count * MINUTE;
    const title = c === 1 ? 'The long one' : content.words(4);
    const [preview, lastId] = [content.words(12), idOf('msg', id + count)];
    work.push(() => {
      conversation.run(cnv, title, agent, preview, lastId, last, count, start, last);
      session.run(ses, cnv, count, start);
      activate.run(ses, cnv);
      member.run(cnv, agent, start);
    });
    for (let ord = 1; ord <= count; ord++) {
      const user = ord % 2 === 1;
      // The mix of the long one counts all its messages. A person writes text only, so the author of
      // every other kind is the agent.
      const block = c === 1 ? content.mixed(ord) : content.text();
      const [mid, at] = [idOf('msg', ++id), last - (count - ord) * MINUTE];
      const [kind, author] = user && block.type === 'text' ? ['user', null] : ['agent', agent];
      const [blocks, text] = [JSON.stringify([block]), textOf([block])];
      work.push(() => {
        message.run(mid, cnv, ses, ord, kind, author, blocks, text, ord, ord, at, at);
      });
      if (work.length >= BATCH) flush();
    }
  }
  flush();
}
