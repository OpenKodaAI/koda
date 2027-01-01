import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { announceResolved, linkChanged, publishLink, setLinkState, type SyncCtx } from './context';
import type { Jobs } from './jobs';
import type { LinkRow } from './links';
import type { OutboxRow } from './outbox';
import { directoryOf, keepSite, markOldMap, siteOf } from './read';

/** How links and what waits on them end (L17 §4.5, §4.6, §5.10.7). */

const MONTH = 30 * 86_400_000;

/** Drops a row without sending it. The value stays in Koda. */
export function dropRow(
  ctx: SyncCtx,
  tx: WriteTx,
  row: OutboxRow,
  why: { expired?: boolean; pushState?: 'koda-only' | 'discarded'; principal?: Principal } = {},
): void {
  const { expired = false, pushState = 'koda-only', principal } = why;
  ctx.outbox.change(tx, row.id, { state: 'dropped' });
  if (row.value.eventId !== undefined)
    ctx.board.writes.external.event(tx, row.value.eventId, { pushState });
  if (row.state === 'awaiting-user' || expired)
    announceResolved(ctx, tx, row, 'discarded', expired, principal);
  ctx.board.writes.external.touched(tx, row.task_id);
}

/** Everything of a link that was not sent. Answers how much that was. */
export function dropAll(ctx: SyncCtx, tx: WriteTx, linkId: string): number {
  const rows = ctx.outbox.ofLink(linkId);
  for (const row of rows) dropRow(ctx, tx, row);
  return rows.length;
}

export function unlinkTask(ctx: SyncCtx, tx: WriteTx, taskId: string, forget: boolean): void {
  for (const row of ctx.outbox.ofTask(taskId)) dropRow(ctx, tx, row);
  // Without a tracker there is nobody to keep a text from.
  for (const { field } of ctx.outbox.holds(taskId)) ctx.outbox.dropHold(tx, taskId, field);
  ctx.board.writes.external.unlink(tx, taskId, forget);
}

export function removeLink(
  ctx: SyncCtx,
  tx: WriteTx,
  jobs: Jobs,
  link: LinkRow,
  by: { reason: 'user' | 'account'; principal: Principal },
): void {
  const unsent = dropAll(ctx, tx, link.id) + ctx.board.reads.external.unsentOf(link.id).length;
  for (const task of ctx.board.reads.external.ofLink(link.id)) unlinkTask(ctx, tx, task.id, false);
  jobs.remove(tx, link.id);
  keepSite(ctx, tx, link.id, null);
  markOldMap(ctx, tx, link.id, false);
  ctx.links.remove(tx, link.id);
  linkChanged(ctx, tx, link, 'delete');
  publishLink(ctx, tx, link, 'disconnected', by.reason, by.principal);
  if (by.reason === 'account')
    ctx.notify.removed(tx, {
      linkId: link.id,
      source: link.source,
      scopeName: link.scope_name,
      unsent,
    });
}

/**
 * Compares the links of an account with it (R4110). Answers the links that must read all their
 * tasks again before anything is sent.
 */
export function alignLinks(ctx: SyncCtx, jobs: Jobs, accountId: string): string[] {
  const connected = ctx.accounts.get(accountId)?.status === 'connected';
  const links = ctx.links.all().filter((link) => link.account_id === accountId);
  const again: string[] = [];
  const changes: ((tx: WriteTx) => void)[] = [];
  for (const link of links) {
    if (!connected) {
      if (link.state === 'active')
        changes.push((tx) => setLinkState(ctx, tx, link, 'disconnected', 'account'));
      continue;
    }
    if (link.state === 'paused') continue;
    const made = siteOf(ctx, link.id);
    const site = ctx.accounts.hasApi(accountId)
      ? directoryOf(ctx, link.source, accountId).site?.(accountId)
      : undefined;
    // The credential is for another site now, where the same numbers are other issues.
    if (made !== undefined && site !== undefined && made !== site) {
      changes.push((tx) => setLinkState(ctx, tx, link, 'paused', 'scope_missing'));
      continue;
    }
    if (link.state === 'disconnected') {
      changes.push((tx) => setLinkState(ctx, tx, link, 'active', null));
      again.push(link.id);
    }
    const transport = ctx.accounts.hasApi(accountId) || link.two_way ? 'api' : 'mcp';
    if (transport !== link.transport) {
      again.push(link.id);
      changes.push((tx) => {
        ctx.links.change(tx, link.id, { transport, updated_at: ctx.clock.now() });
        markOldMap(ctx, tx, link.id, transport === 'api');
        jobs.fit(tx, { ...link, transport });
        linkChanged(ctx, tx, link);
      });
    }
  }
  if (changes.length > 0) ctx.db.write((tx) => changes.forEach((change) => change(tx)));
  return again;
}

/** Nobody answered for 30 days, or the account did not come back for as long. */
export function expire(ctx: SyncCtx): void {
  const before = ctx.clock.now() - MONTH;
  const rows = [
    ...ctx.outbox.stale(before),
    ...ctx.links
      .all()
      .filter((link) => link.state === 'disconnected' && link.updated_at <= before)
      .flatMap((link) =>
        ctx.outbox
          .ofLink(link.id)
          .filter(({ state }) => state === 'pending' || state === 'sending'),
      ),
  ];
  if (rows.length === 0) return;
  ctx.db.write((tx) => {
    for (const row of rows) dropRow(ctx, tx, row, { expired: true });
  });
}

/** When something expires next. */
export function nextExpiry(ctx: SyncCtx): number | null {
  const oldest = [
    ctx.outbox.oldestAnswer(),
    ...ctx.links
      .all()
      .filter((link) => link.state === 'disconnected' && ctx.outbox.queue(link.id).length > 0)
      .map((link) => link.updated_at),
  ].flatMap((at) => at ?? []);
  return oldest.length === 0 ? null : Math.min(...oldest) + MONTH;
}
