import type { SearchHit } from '@koda/contracts/entities/search';
import { isId } from '@koda/contracts/ids';
import { toIso } from '../kernel';
import type { MessageRow } from './reads';

/**
 * Message hits of `search.query`, folded into their conversation (L25 §5.1 rule 4, AC 3): the
 * body tier over `message` documents, best message per conversation, as a `conversation` hit whose
 * `href` opens that message (`/chat/<cnv>?message=<msg>`) and whose `subtitle` is the snippet
 * (raw data, not prose). A message counts only while its conversation's document exists and is
 * not hidden (AC 4, AC 19): the parent's row is read at query time, so hiding or deleting a
 * conversation needs no re-index of its messages.
 */

/** Rule 5 kind weight of a message. */
export const MESSAGE_WEIGHT = 0.7;

export interface FoldedHit {
  hit: SearchHit;
  at: number;
  messageId?: string;
}

export function messageHits(
  rows: readonly MessageRow[],
  input: { qlen: number; now: number; recency: (updatedAt: number, now: number) => number },
): Map<string, FoldedHit> {
  const best = new Map<string, FoldedHit>();
  for (const row of rows) {
    if (!isId('cnv', row.parent_id) || !isId('msg', row.entity_id)) continue;
    const strength = Math.max(0, -row.rank);
    const tier = (input.qlen * strength) / (1 + strength);
    const score = tier * MESSAGE_WEIGHT * input.recency(row.updated_at, input.now);
    const known = best.get(row.parent_id);
    if (known && known.hit.score >= score) continue;
    best.set(row.parent_id, {
      at: row.updated_at,
      messageId: row.entity_id,
      hit: {
        kind: 'conversation',
        entityId: row.parent_id,
        id: `conversation:${row.parent_id}`,
        title: row.title,
        ranges: [],
        at: toIso(row.updated_at),
        href: `/chat/${row.parent_id}?message=${row.entity_id}`,
        score,
      },
    });
  }
  return best;
}
