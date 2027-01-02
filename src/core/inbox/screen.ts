import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../db';
import type { InboxNotices } from './ports';
import { chatHref } from './producers/keys';
import { AWAKE } from './rows';

/** Left out of a list or a count: its page is in front of the person. */
export const SHOWN = 'id not in (select value from json_each(@hidden))';

interface Page {
  id: string;
  kind: string;
  href: string;
  conversation_id: string | null;
}

/**
 * What the person has in front of them does not also wait in the inbox (L25 §5.10): a question is
 * left out while its page is on screen and comes back when they leave without an answer, and news
 * is read once its page was on screen.
 */
export function createScreen(
  db: Db,
  now: () => number,
  notices: () => Pick<InboxNotices, 'visible'> | undefined,
) {
  const unread = db.conn.prepare<{ now: number }, Page>(
    `select id, kind, href, conversation_id from inbox_items where read_at is null and ${AWAKE}`,
  );
  /** The questions that the last read on this computer left out. */
  let last = '[]';

  function onScreen(): Page[] {
    const screen = notices();
    if (!screen) return [];
    return unread
      .all({ now: now() })
      .filter(
        ({ href, conversation_id: cnv }) =>
          screen.visible(href) || (cnv !== null && screen.visible(chatHref(cnv))),
      );
  }
  const questions = (pages: readonly Page[]) =>
    JSON.stringify(pages.filter(({ kind }) => kind === 'decision').map(({ id }) => id));

  return {
    /** The ids to leave out, as JSON. A device is not at this screen, so it sees every question. */
    hidden(viewer: Principal = 'local-desktop'): string {
      if (viewer !== 'local-desktop') return '[]';
      last = questions(onScreen());
      return last;
    },
    /** The windows show something else now. Returns what changed for it, or undefined for nothing. */
    look(tx: WriteTx): string[] | undefined {
      const pages = onScreen();
      const news = pages.filter(({ kind }) => kind !== 'decision').map(({ id }) => id);
      const read = tx.conn.prepare('update inbox_items set read_at = ? where id = ?');
      for (const id of news) read.run(now(), id);
      return questions(pages) === last && news.length === 0 ? undefined : news;
    },
  };
}

export type Screen = ReturnType<typeof createScreen>;
