import type { StoredEvent, WriteTx } from '../../db';
import type { Interests } from './interest';
import { handledValue, scopedField, type Matcher, type Received } from './match';
import type { EventIntakeDeps, EventResource } from './ports';
import { KEPT } from './store';

/** What moves with an event automation when another place fires it, and what comes back (L18 §5.13.3). */

export type HandledEvent = { source: string; accountId: string; at: number } & (
  | { form: 'key'; dedupKey: string }
  /** The other place counts its keys by itself, so it says what changed. */
  | { form: 'value'; itemId: string; field: string; digest: string }
);

export type Position = EventResource & { cursor: string | null; etag?: string | undefined };

export interface AdoptedEvents {
  automationId: string;
  hostId: string;
  handled: readonly HandledEvent[];
  /** Up to when the other place looked at events, on this clock. Null when nobody can say. */
  through: number | null;
  cursors: readonly Position[];
  /** The last event that was stored here before the automation left. */
  leftAt: number;
  /** The last one before it came back: the consumer of the triggers takes the later ones. */
  backAt: number;
}

export interface EventHandOver {
  /** While the automation is still fired here. */
  seed(automationId: string, limit: number): { handled: HandledEvent[]; cursors: Position[] };
  /** After the record says that this computer fires it again, in the same transaction. */
  adopt(tx: WriteTx, input: AdoptedEvents): void;
  /** `eventSeq`: also after it left, with the last event that was still for this computer. */
  watchedBy(automationId: string, eventSeq?: number): (EventResource & { events: string[] })[];
}

/** The other place polls at its own pace, so it may have stopped before it saw the newest events. */
const LAG = 15 * 60_000;

/** Where a resource is read on from. */
export function createPositions({ conn }: EventIntakeDeps['db']) {
  const position = conn.prepare<
    [string, string, string],
    { cursor: string | null; etag: string | null }
  >('select cursor, etag from event_polls where source = ? and account_id = ? and resource = ?');
  return ({ source, accountId, resource }: EventResource): Position => {
    const row = position.get(source, accountId, resource);
    return {
      ...{ source, accountId, resource, cursor: row?.cursor ?? null },
      ...(row?.etag ? { etag: row.etag } : {}),
    };
  };
}

export function createEventHandOver(
  deps: Pick<EventIntakeDeps, 'db' | 'clock'> & {
    interests: Pick<Interests, 'watchedBy'>;
    matcher: Pick<Matcher, 'match'>;
    load(id: string): StoredEvent | undefined;
  },
): EventHandOver {
  const { conn } = deps.db;
  const positionOf = createPositions(deps.db);

  return {
    watchedBy: deps.interests.watchedBy,
    seed(automationId, limit) {
      const watched = deps.interests.watchedBy(automationId);
      const accounts = new Map(watched.map((at) => [`${at.source}:${at.accountId}`, at]));
      const handled = [...accounts.values()].flatMap(({ source, accountId }) =>
        conn
          .prepare<[string, string, number, number], { dedup_key: string; seen_at: number }>(
            `select dedup_key, seen_at from event_keys
              where source = ? and account_id = ? and seen_at > ? and dedup_key not glob 'dlv:*'
              order by seen_at desc limit ?`,
          )
          .all(source, accountId, deps.clock.now() - KEPT.keys, limit)
          .filter((row) => scopedField(row.dedup_key) === null)
          .map((row) => ({
            form: 'key' as const,
            source,
            accountId,
            dedupKey: row.dedup_key,
            at: row.seen_at,
          })),
      );
      const cursors = watched.map(positionOf);
      return { handled: handled.slice(0, limit), cursors };
    },
    adopt(tx, { automationId, hostId, handled, through, cursors, leftAt, backAt }) {
      const keep = tx.conn.prepare(
        `insert into automation_handled_keys (automation_id, form, dedup_key, host_id, at, through)
         values (?, ?, ?, ?, ?, ?)
         on conflict do update set at = max(at, excluded.at), through = max(through, excluded.through)`,
      );
      for (const entry of handled) {
        const key =
          entry.form === 'key'
            ? entry.dedupKey
            : handledValue(entry, entry.itemId, entry.field, entry.digest);
        keep.run(automationId, entry.form, key, hostId, entry.at, through ?? entry.at);
      }
      const watched = new Set(
        deps.interests
          .watchedBy(automationId)
          .map((at) => JSON.stringify([at.source, at.accountId, at.resource])),
      );
      const now = deps.clock.now();
      for (const { source, accountId, resource, cursor, etag } of cursors) {
        // Nobody else watched it here, so the position went away with the automation. Without one
        // the first look would take what happened since the other place stopped for old.
        if (cursor === null || !watched.has(JSON.stringify([source, accountId, resource])))
          continue;
        tx.conn
          .prepare(
            `insert into event_polls
               (source, account_id, resource, cursor, etag, mode, interval_s, next_poll_at)
             values (?, ?, ?, ?, ?, 'primary', 60, ?) on conflict do nothing`,
          )
          .run(source, accountId, resource, cursor, etag ?? null, now);
      }
      // It may have fired anything, and what fires twice cannot be undone (R4344).
      if (through === null) return;
      // Another reader of the resource may have brought events that neither place has fired.
      const missed = tx.conn
        .prepare<[number, number, number], { id: string }>(
          `select id from events
            where name = 'integration.event_received' and seq > ? and seq <= ? and at >= ?
            order by seq`,
        )
        .all(leftAt, backAt, through - LAG);
      for (const { id } of missed) {
        const event = deps.load(id);
        if (event) deps.matcher.match(tx, event as Received, automationId);
      }
    },
  };
}
