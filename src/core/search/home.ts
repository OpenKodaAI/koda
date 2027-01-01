import {
  SEARCH_HOME_MAX,
  SEARCH_TITLE_MAX,
  type SearchHit,
  type SearchHome,
} from '@koda/contracts/entities/search';
import type { NeedsYouItem } from '@koda/contracts/entities/inbox';
import { isId } from '@koda/contracts/ids';
import type { Db } from '../db';

export interface HomeDeps {
  db: Pick<Db, 'conn'>;
  /** The needs-you rows, oldest first (L25 §5.13). */
  waiting(): NeedsYouItem[];
}

/** What a row is about, as a kind of hit: its task, else its conversation, else its agent. */
function subjectOf(row: NeedsYouItem) {
  const { taskId, conversationId, agentId } = row;
  if (isId('tsk', taskId)) return { kind: 'task', entityId: taskId } as const;
  if (isId('cnv', conversationId))
    return { kind: 'conversation', entityId: conversationId } as const;
  if (isId('agt', agentId)) return { kind: 'agent', entityId: agentId } as const;
  return undefined;
}

/**
 * `search.home` (L25 §3.1): the rows that wait for the user, those that expire first ahead of
 * the rest, then the oldest. One hit per subject: two waiting runs of one task open the same place.
 */
export function createSearchHome(deps: HomeDeps): () => SearchHome {
  const title = deps.db.conn
    .prepare('select title from search_docs where kind = ? and entity_id = ?')
    .pluck();
  // A row that never expires comes after every row that does.
  const expiry = (row: NeedsYouItem) =>
    row.expiresAt === null ? Number.POSITIVE_INFINITY : Date.parse(row.expiresAt);

  return () => {
    const rows = deps.waiting().toSorted((a, b) => {
      const [left, right] = [expiry(a), expiry(b)];
      return left === right
        ? Date.parse(a.pendingSince) - Date.parse(b.pendingSince)
        : left - right;
    });
    const hits = new Map<string, SearchHit>();
    for (const row of rows) {
      const subject = subjectOf(row);
      if (!subject) continue;
      const id = `${subject.kind}:${subject.entityId}`;
      const name = title.get(subject.kind, subject.entityId) as string | undefined;
      if (name === undefined || hits.has(id)) continue;
      hits.set(id, {
        ...subject,
        id,
        title: name.slice(0, SEARCH_TITLE_MAX),
        subtitle: row.title,
        ranges: [],
        at: row.pendingSince,
        href: row.href,
        score: SEARCH_HOME_MAX - hits.size,
      });
      if (hits.size === SEARCH_HOME_MAX) break;
    }
    return { needsYou: [...hits.values()] };
  };
}
