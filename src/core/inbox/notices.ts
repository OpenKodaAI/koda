import { InboxKindSchema } from '@koda/contracts/entities/inbox';
import { MessageParamsSchema } from '@koda/contracts/schemas/error';
import type { Db } from '../db';
import type { NoticeItem } from './ports';
import { AWAKE } from './rows';

interface NoticeRow {
  id: string;
  kind: string;
  title_key: string;
  title_params: string;
  body_key: string | null;
  body_params: string;
  body_text: string | null;
  href: string;
  at: number;
  unread: number;
}

const params = (json: string) => MessageParamsSchema.parse(JSON.parse(json));

function noticeOf(row: NoticeRow): NoticeItem {
  return {
    id: row.id,
    kind: InboxKindSchema.parse(row.kind),
    titleKey: row.title_key,
    titleParams: params(row.title_params),
    ...(row.body_key === null
      ? {}
      : { bodyKey: row.body_key, bodyParams: params(row.body_params) }),
    ...(row.body_text === null ? {} : { bodyText: row.body_text }),
    href: row.href,
    at: row.at,
    unread: row.unread === 1,
  };
}

/** The items as the notifications read them (L25 §5.9). */
export function createNoticeReader(db: Db, now: () => number) {
  const columns = `id, kind, title_key, title_params, body_key, body_params, body_text, href, at,
    (read_at is null and ${AWAKE}) as unread from inbox_items`;
  const one = db.conn.prepare(`select ${columns} where id = @id`);
  const recent = db.conn.prepare(
    `select ${columns} where created_at > @since and read_at is null and ${AWAKE} order by at, id`,
  );
  return {
    notice(id: string): NoticeItem | undefined {
      const row = one.get({ id, now: now() }) as NoticeRow | undefined;
      return row && noticeOf(row);
    },
    unreadSince: (since: number) =>
      (recent.all({ since, now: now() }) as NoticeRow[]).map(noticeOf),
  };
}
