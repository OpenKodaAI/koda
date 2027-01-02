import {
  ServiceBlockSchema,
  type ServiceBlockEntity,
  type ServiceItemEntity,
} from '@koda/contracts/entities/service-card';
import { SERVICE_ITEMS_MAX } from '@koda/contracts/service-cards';
import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';

const Blocks = z.array(z.looseObject({ type: z.string() }));

/** What a later answer says of an item wins. What it does not say stays, as the text of a mail. */
function joined(before: ServiceItemEntity, after: ServiceItemEntity): ServiceItemEntity {
  return { ...before, ...after };
}

/** One card for both answers, with each item once and the order of the first. */
export function mergeCards(
  before: ServiceBlockEntity,
  after: ServiceBlockEntity,
): ServiceBlockEntity {
  const left = [...after.items];
  const kept = before.items.map((item) => {
    const at = left.findIndex((one) => one.ref !== undefined && one.ref === item.ref);
    const [again] = at < 0 ? [] : left.splice(at, 1);
    return again ? joined(item, again) : item;
  });
  const items = [...kept, ...left];
  const more =
    (before.more ?? 0) + (after.more ?? 0) + Math.max(0, items.length - SERVICE_ITEMS_MAX);
  const { more: _, ...card } = after;
  return { ...card, items: items.slice(0, SERVICE_ITEMS_MAX), ...(more > 0 ? { more } : {}) };
}

/**
 * The card that a new answer goes into: the last one of the same service, account and kind that
 * has only steps and other cards after it. What was written or done always has a card of its own.
 */
function opened(
  tx: WriteTx,
  messageId: string,
  card: ServiceBlockEntity,
): { index: number; card: ServiceBlockEntity } | null {
  if (card.outcome !== 'found') return null;
  const raw = tx.conn
    .prepare<[string], string>('select blocks from messages where id = ?')
    .pluck()
    .get(messageId);
  const blocks = Blocks.safeParse(JSON.parse(raw ?? '[]')).data ?? [];
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (block?.type === 'work') continue;
    const before = ServiceBlockSchema.safeParse(block).data;
    if (!before) return null;
    if (
      before.outcome === 'found' &&
      before.integrationId === card.integrationId &&
      before.accountId === card.accountId &&
      before.items[0]?.kind === card.items[0]?.kind &&
      card.items[0]?.kind !== 'rows'
    )
      return { index, card: before };
  }
  return null;
}

/** Puts the card of a call into the open reply of its run (L08 §9.4). */
export function postServiceCard(
  ctx: Pick<EngineCtx, 'appendIn' | 'updateIn'>,
  tx: WriteTx,
  messageId: string,
  card: ServiceBlockEntity,
  stepId: string,
): void {
  const open = opened(tx, messageId, card);
  if (open) ctx.updateIn(tx, messageId, open.index, mergeCards(open.card, card), 'system');
  else ctx.appendIn(tx, messageId, card, stepId);
}
