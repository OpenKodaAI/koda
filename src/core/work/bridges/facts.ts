import type { Db } from '../../db';
import { toIso, type Clock } from '../../kernel';
import { readCursor } from './places';
import { BUSINESS } from './transports/whatsapp';

/** What the tools of a WhatsApp account may know of its chats. The vendor lists none (L16 §5.12). */

const DAY = 24 * 3_600_000;
const LISTED = 200;

interface ChatRow {
  to: string;
  name: string;
  at: number;
}

export function whatsappChats({ db, clock }: { db: Db; clock: Clock }, accountId: string) {
  const open = (at: number) => at + DAY > clock.now();
  const chat = db.conn
    .prepare<[string, string, string], number | null>(
      `select last_message_at from bridge_chats
        where account_id = ? and chat_id = ? and external_user_id = ?`,
    )
    .pluck();
  return {
    list: () =>
      db.conn
        .prepare<[string, number], ChatRow>(
          `select c.chat_id as "to", p.label as name, c.last_message_at as at
             from bridge_chats c join bridge_pairings p using (account_id, external_user_id)
            where c.account_id = ? and c.chat_id = c.external_user_id
              and c.last_message_at is not null
            order by c.last_message_at desc limit ?`,
        )
        .all(accountId, LISTED)
        .map(({ to, name, at }) => ({ to, name, lastMessageAt: toIso(at), windowOpen: open(at) })),
    businessId: () => readCursor(db.conn, accountId, BUSINESS),
    windowOpen: (to: string) => open(chat.get(accountId, to, to) ?? 0),
  };
}
