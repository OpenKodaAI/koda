import { INBOX_SNOOZE } from '@koda/contracts/rpc/search';
import type { InboxFilter } from '@koda/contracts/entities/inbox';
import { KodaError, toIso } from '../kernel';
import type { CommandResult } from '../db';
import type { InboxContext } from './context';
import { PENDING } from './resolve';
import { AWAKE, LIVE, NOT_PENDING_DECISION, filterSql } from './rows';

/** Inbox commands (L25 §3.2, §4.1, §5.5). Each commits one change-feed row set on topic `inbox`. */

/**
 * Marking an item unread must not make it a second unread, awake item for its `coalesce_key`
 * (the partial UNIQUE index): such an item stays read, the unread one already stands for it.
 */
const NO_UNREAD_TWIN = `(coalesce_key is null or snoozed_until is not null or not exists (
  select 1 from inbox_items twin where twin.coalesce_key = inbox_items.coalesce_key
    and twin.id <> inbox_items.id and twin.read_at is null and twin.snoozed_until is null))`;

function ok(changeSeq: number): CommandResult<{ ok: true }> {
  return { value: { ok: true }, changeSeq };
}

export function markRead(
  ctx: InboxContext,
  ids: readonly string[],
  read: boolean,
): CommandResult<{ ok: true }> {
  const now = ctx.clock.now();
  return ctx.mutate((tx) => {
    const sql = read
      ? `update inbox_items set read_at = @now
         where id = @id and read_at is null and ${NOT_PENDING_DECISION}`
      : `update inbox_items set read_at = null
         where id = @id and read_at is not null and ${LIVE} and ${NO_UNREAD_TWIN}`;
    const stmt = tx.conn.prepare(sql);
    return [...new Set(ids)].filter((id) => stmt.run({ now, id }).changes > 0);
  }, ok);
}

export function markAllRead(ctx: InboxContext, filter: InboxFilter): CommandResult<{ ok: true }> {
  const now = ctx.clock.now();
  return ctx.mutate(
    (tx) =>
      tx.conn
        .prepare(
          `update inbox_items set read_at = @now
           where read_at is null and ${AWAKE} and ${filterSql(filter, ctx.projection())} and ${NOT_PENDING_DECISION}
           returning id`,
        )
        .pluck()
        .all({ now }) as string[],
    ok,
  );
}

/**
 * `inbox.clear` (L25 §3.2): the read items of the filter leave the inbox. One that is read while its
 * subject still waits for the person stays, because nothing else would say where that is.
 */
export function clearRead(ctx: InboxContext, filter: InboxFilter): CommandResult<{ ok: true }> {
  const now = ctx.clock.now();
  return ctx.mutate(
    (tx) =>
      tx.conn
        .prepare(
          `update inbox_items set settled_at = @now
           where read_at is not null and ${AWAKE} and ${filterSql(filter, ctx.projection())}
             and not ${PENDING}
           returning id`,
        )
        .pluck()
        .all({ now }) as string[],
    ok,
  );
}

/**
 * `inbox.snooze` (L25 §3.2, §4.1): hidden until `until` (default now + 3 h, 15 min–7 days ahead),
 * then unread again, so snoozing also clears `read_at`. A pending decision is clamped to its
 * approval's `expires_at` (the needs-you row carries it, AC 14); the item stays in the projection
 * and its count while snoozed.
 */
export function snooze(
  ctx: InboxContext,
  id: string,
  until: string | undefined,
): CommandResult<{ until: string }> {
  const now = ctx.clock.now();
  const requested = until === undefined ? now + INBOX_SNOOZE.defaultMs : Date.parse(until);
  if (!(requested - now >= INBOX_SNOOZE.minMs && requested - now <= INBOX_SNOOZE.maxMs)) {
    throw new KodaError('inbox.snooze_range', {
      params: { minMinutes: INBOX_SNOOZE.minMs / 60_000, maxDays: INBOX_SNOOZE.maxMs / 86_400_000 },
    });
  }
  let at = requested;
  const result = ctx.mutate(
    (tx) => {
      const expiry = tx.conn
        .prepare(
          `select n.expires_at from inbox_items i join needs_you n on n.key = i.needs_you_key
           where i.id = ? and i.kind = 'decision' and i.resolved_option_id is null`,
        )
        .pluck()
        .get(id) as number | null | undefined;
      if (typeof expiry === 'number') at = Math.min(at, expiry);
      const changes = tx.conn
        .prepare(
          `update inbox_items set snoozed_until = ?, read_at = null where id = ? and ${LIVE}`,
        )
        .run(at, id).changes;
      if (changes === 0) throw new KodaError('rpc.not_found', { detail: 'inbox item' });
      return [id];
    },
    (changeSeq) => ({ value: { until: toIso(at) }, changeSeq }),
  );
  ctx.rearm();
  return result;
}

/**
 * `inbox.unsnooze`: the item is awake and unread at once, without a notification (L25 §4.1). It
 * keeps a `snoozed_until` in the past (now), like an item whose snooze ran out, so waking never
 * collides with a newer unread item of the same `coalesce_key`.
 */
export function unsnooze(ctx: InboxContext, id: string): CommandResult<{ ok: true }> {
  const now = ctx.clock.now();
  const result = ctx.mutate((tx) => {
    const row = tx.conn
      .prepare(`select snoozed_until from inbox_items where id = ? and ${LIVE}`)
      .get(id) as { snoozed_until: number | null } | undefined;
    if (!row) throw new KodaError('rpc.not_found', { detail: 'inbox item' });
    if (row.snoozed_until === null || row.snoozed_until <= now) return [];
    tx.conn
      .prepare('update inbox_items set snoozed_until = ?, read_at = null where id = ?')
      .run(now, id);
    return [id];
  }, ok);
  ctx.rearm();
  return result;
}
