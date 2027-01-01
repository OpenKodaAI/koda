import type { SubscriptionState } from '@koda/contracts/entities/event-sources';
import type { EventPayload } from '@koda/contracts/events';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../../db';
import type { Interests } from './interest';
import type { Jobs } from './jobs';
import type { Notes } from './notes';
import type { EventIntakeDeps, EventResource } from './ports';
import { resourceOf, type SubscriptionRow } from './rows';

/** The states of a subscription and what moves them (L18 §4.5). */

const MINUTE = 60_000;
const DAY = 24 * 3_600_000;
export const VERIFY_WAIT = 10 * MINUTE;
const BAD_SIGNATURES = 5;
const MISSES = 2;

type Payload = EventPayload<'event_subscription.changed'>;

export function createStates(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'feed' | 'publisher'> & {
    interests: Interests;
    jobs: Jobs;
    notes: Notes;
    /** After the commit: the pace of a poll or the need of the listener may have changed. */
    changed(): void;
  },
) {
  const { db, clock, notes } = deps;
  const refused = new Map<string, number[]>();

  const byId = (id: string) =>
    db.conn
      .prepare<[string], SubscriptionRow>('select * from event_subscriptions where id = ?')
      .get(id);
  const all = () =>
    db.conn
      .prepare<[], SubscriptionRow>('select * from event_subscriptions order by created_at, id')
      .all();
  const of = ({ source, accountId, resource }: EventResource, receiver = 'desktop') =>
    db.conn
      .prepare<[string, string, string, string], SubscriptionRow>(
        `select * from event_subscriptions
          where source = ? and account_id = ? and resource = ? and receiver = ?`,
      )
      .get(source, accountId, resource, receiver);

  function move(
    tx: WriteTx,
    row: SubscriptionRow,
    to: SubscriptionState,
    { code, principal = 'system' }: { code?: KodaErrorCode; principal?: Principal } = {},
  ): void {
    const current = byId(row.id);
    if (!current) return;
    const lastError = to === 'failing' ? (code ?? null) : null;
    if (current.state === to && current.last_error === lastError) return;
    const now = clock.now();
    tx.conn
      .prepare(
        `update event_subscriptions set state = ?, last_error = ?,
           last_verified_at = coalesce(?, last_verified_at) where id = ?`,
      )
      .run(to, lastError, to === 'verified' ? now : null, row.id);
    if (to !== 'pending') notes.patch(tx, row.id, { verifyUntil: undefined, misses: undefined });
    publishEvent(
      deps.publisher,
      tx,
      'event_subscription.changed',
      principal,
      {
        source: current.source,
        accountId: current.account_id as Payload['accountId'],
        subscriptionId: current.id as Payload['subscriptionId'],
        receiver: current.receiver as Payload['receiver'],
        from: current.state,
        to,
        ...(code === undefined ? {} : { code }),
      },
      { entityKind: 'event_subscription', entityId: current.id },
    );
    if (to === 'failing' && code !== undefined)
      deps.jobs.failing(tx, resourceOf(current), 'webhook', code);
    if (to === 'verified') deps.jobs.recovered(tx, resourceOf(current), 'webhook');
    // The delay that an automation shows follows the path (§3.1).
    const watching = deps.interests.of(resourceOf(current))?.automationIds ?? [];
    deps.feed.append(
      tx,
      [...new Set(watching)].map((id) => ({ topic: 'automations', entityId: id, op: 'upsert' })),
    );
    tx.afterCommit(deps.changed);
  }

  return {
    byId,
    all,
    of,
    move,
    byToken: (token: string) =>
      db.conn
        .prepare<[string], SubscriptionRow>(
          "select * from event_subscriptions where token = ? and receiver = 'desktop'",
        )
        .get(token),
    /** Every signed delivery proves the address, whatever the state was. */
    delivered(tx: WriteTx, row: SubscriptionRow): void {
      refused.delete(row.id);
      tx.conn
        .prepare('update event_subscriptions set last_delivery_at = ? where id = ?')
        .run(clock.now(), row.id);
      if (row.state !== 'verified') move(tx, row, 'verified');
    },
    /** Five in ten minutes: the secret is not the vendor's any more. */
    badSignature(row: SubscriptionRow): void {
      const now = clock.now();
      const times = (refused.get(row.id) ?? []).filter((at) => at > now - VERIFY_WAIT);
      times.push(now);
      refused.set(row.id, times);
      if (times.length < BAD_SIGNATURES) return;
      refused.delete(row.id);
      if (row.state === 'verified')
        db.write((tx) => move(tx, row, 'failing', { code: 'automation.subscription_unverified' }));
    },
    throttled(row: SubscriptionRow): void {
      const now = clock.now();
      // A flood is written down once a second, not once a request.
      if (row.last_throttled_at !== null && now - row.last_throttled_at < 1_000) return;
      db.write((tx) =>
        tx.conn
          .prepare('update event_subscriptions set last_throttled_at = ? where id = ?')
          .run(now, row.id),
      );
    },
    /** A reconcile pass ended and found events that no delivery had brought. */
    reconciled(tx: WriteTx, resource: EventResource, found: number): void {
      const row = of(resource);
      if (!row) return;
      const now = clock.now();
      const { misses = [], lastPassAt = row.created_at } = notes.get(row.id);
      const refusedHere = row.last_throttled_at !== null && row.last_throttled_at >= lastPassAt;
      const kept = misses.filter((at) => at > now - DAY);
      if (found > 0 && !refusedHere) kept.push(now);
      notes.patch(tx, row.id, { misses: kept.length > 0 ? kept : undefined, lastPassAt: now });
      if (kept.length >= MISSES && row.state === 'verified')
        move(tx, row, 'failing', { code: 'automation.subscription_unverified' });
    },
  };
}

export type States = ReturnType<typeof createStates>;
