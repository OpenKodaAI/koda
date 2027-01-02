import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { InboxContext } from './context';
import { NewInboxItemSchema, type NewInboxItem } from './item-input';
import { AWAKE, LIVE } from './rows';

/** The producers' write (`InboxWriter.add`), with coalescing (L25 §5.5). */

/** What an item is about. The newest occurrence decides all of it (R4714). */
const CONTENT = [
  'kind',
  'variant',
  'title_key',
  'title_params',
  'body_key',
  'body_params',
  'body_text',
  'detail',
  'agent_id',
  'href',
  'source',
  'approval_id',
  'needs_you_key',
  'event_seq',
  'conversation_id',
  'message_id',
  'task_id',
  'automation_id',
  'run_id',
  'at',
] as const;

const INSERT = `insert into inbox_items (id, coalesce_key, count, created_at, ${CONTENT.join(', ')})
  values (@id, @coalesce_key, coalesce(@count, 1), @created_at,
    ${CONTENT.map((column) => `@${column}`).join(', ')})`;

const JOIN = `update inbox_items set count = coalesce(@count, count + 1),
  ${CONTENT.map((column) => `${column} = @${column}`).join(', ')} where id = @id`;

/** The read items of a subject that has news: the new item says what there is to say (L25 §5.5). */
const OLDER = `update inbox_items set settled_at = @now
  where coalesce_key = @key and read_at is not null and settled_at is null`;

function contentOf(
  item: NewInboxItem,
  at: number,
): Record<(typeof CONTENT)[number] | 'count', string | number | null> {
  return {
    count: item.count ?? null,
    kind: item.kind,
    variant: item.variant ?? null,
    title_key: item.titleKey,
    title_params: JSON.stringify(item.titleParams ?? {}),
    body_key: item.bodyKey ?? null,
    body_params: JSON.stringify(item.bodyParams ?? {}),
    body_text: item.bodyText ?? null,
    detail: item.detail ?? null,
    agent_id: item.agentId ?? null,
    href: item.href,
    source: item.source ?? null,
    approval_id: item.approvalId ?? null,
    needs_you_key: item.needsYouKey ?? null,
    event_seq: item.eventSeq,
    conversation_id: item.conversationId ?? null,
    message_id: item.messageId ?? null,
    task_id: item.taskId ?? null,
    automation_id: item.automationId ?? null,
    run_id: item.runId ?? null,
    at,
  };
}

/** Lets the notifications decide about an item in the write that made it (L25 §4.2). */
function announce(ctx: InboxContext, tx: WriteTx, id: string): void {
  const item = ctx.notice(id);
  if (item && ctx.notices()?.added(item, tx))
    tx.conn.prepare('update inbox_items set read_at = ? where id = ?').run(ctx.clock.now(), id);
}

/** The unread item that a new one joins; one that still waits for the user also while put off. */
function twinOf(tx: WriteTx, item: NewInboxItem, now: number): string | undefined {
  if (!item.coalesceKey) return undefined;
  return tx.conn
    .prepare(
      `select id from inbox_items where coalesce_key = @key and read_at is null
         and (${AWAKE} or (@needsYouKey is not null and needs_you_key = @needsYouKey))
       order by at desc limit 1`,
    )
    .pluck()
    .get({ key: item.coalesceKey, now, needsYouKey: item.needsYouKey ?? null }) as
    string | undefined;
}

function parse(input: NewInboxItem): NewInboxItem {
  const parsed = NewInboxItemSchema.safeParse(input);
  if (!parsed.success) {
    throw new KodaError('core.internal', { detail: 'invalid inbox item' });
  }
  return parsed.data;
}

export function addItem(
  ctx: InboxContext,
  input: NewInboxItem,
  tx: WriteTx | undefined,
): { id: string; coalesced: boolean } {
  const item = parse(input);
  const now = ctx.clock.now();
  const content = contentOf(item, item.at ?? now);
  return ctx.inTx(tx, (inner) => {
    const twin = twinOf(inner, item, now);
    if (twin !== undefined) {
      inner.conn.prepare(JOIN).run({ ...content, id: twin });
      announce(ctx, inner, twin);
      ctx.changed(inner, [twin]);
      return { id: twin, coalesced: true };
    }
    const id = ctx.ids.next('inb');
    if (item.coalesceKey) inner.conn.prepare(OLDER).run({ now, key: item.coalesceKey });
    inner.conn
      .prepare(INSERT)
      .run({ ...content, id, coalesce_key: item.coalesceKey ?? null, created_at: now });
    announce(ctx, inner, id);
    ctx.changed(inner, [id]);
    inner.afterCommit(() => ctx.bus.emit('inbox.item_created', { itemId: id, kind: item.kind }));
    return { id, coalesced: false };
  });
}

/** What a restated item takes over. Its time stays: nothing new happened. */
const RESTATED = CONTENT.filter((column) => column !== 'at' && column !== 'event_seq');
const RESTATE = `update inbox_items set count = coalesce(@count, count),
  ${RESTATED.map((column) => `${column} = @${column}`).join(', ')}
  where id = @id and not (count is coalesce(@count, count)
    and ${RESTATED.map((column) => `${column} is @${column}`).join(' and ')})`;

/**
 * Writes the open item of a subject again, when there is less to say than before: it is no news, so
 * nothing is announced (L25 §5.5). Undefined: no item is open.
 */
export function restateItem(
  ctx: InboxContext,
  input: NewInboxItem & { coalesceKey: string },
  tx: WriteTx,
): string | undefined {
  const item = parse(input);
  const id = tx.conn
    .prepare(
      `select id from inbox_items where coalesce_key = ? and read_at is null and ${LIVE}
       order by at desc limit 1`,
    )
    .pluck()
    .get(input.coalesceKey) as string | undefined;
  if (id === undefined) return undefined;
  const { at: _, ...content } = contentOf(item, 0);
  if (tx.conn.prepare(RESTATE).run({ ...content, id }).changes > 0) ctx.changed(tx, [id]);
  return id;
}
