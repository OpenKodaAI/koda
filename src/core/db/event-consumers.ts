import { parseEventPayload, type EventName, type EventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import { slice, type Clock } from '../kernel';
import type { Db, EventCursors, WriteTx } from './ports';
import { attempt, isUnwritable } from './sqlite';

const PAGE = 200;
/** A handler that throws is tried this many times in all before its event is passed over. */
export const MAX_EVENT_ATTEMPTS = 3;
/**
 * The wait before a failed event is tried again. Other events do not shorten it: they come in
 * bursts, and would use up every attempt while the cause of the failure still lasts (R4579).
 */
export const RETRY_MS = 1_000;
/** While nothing can be written the wait doubles up to this one. */
const LONGEST_RETRY_MS = 30_000;

/** A stored event whose payload matched the catalogue. */
export type StoredEvent<N extends EventName = EventName> = {
  [K in N]: {
    id: string;
    seq: number;
    at: number;
    name: K;
    principal: Principal;
    payload: EventPayload<K>;
  };
}[N];

export interface EventConsumer<N extends EventName = EventName> {
  /** The row of `event_cursors` (L18 §2.5). */
  name: string;
  events: readonly N[];
  /**
   * Handles one event in the transaction that also moves the cursor, so it happens exactly once.
   * A throw rolls everything of the event back.
   */
  handle(event: StoredEvent<N>, tx: WriteTx): void;
  /**
   * Builds the projection from current state. It runs when the cursor is missing and after an
   * event was passed over. A consumer without it starts at the newest event.
   */
  rebuild?(tx: WriteTx): void;
}

/** The durable consumers of the stored events (L18 §2.5, R4104). */
export interface WorkEvents {
  /** Consumers handle the events in the order in which they were registered. */
  consume<N extends EventName>(consumer: EventConsumer<N>): void;
  /** Catches up, then follows the feed. A consumer added later catches up at once. */
  start(): void;
  stop(): void;
  /** Handles every pending event now, but no event that failed and waits for its next attempt. */
  drain(): void;
}

export interface WorkEventsDeps {
  db: Db;
  clock: Clock;
  cursors: EventCursors;
  /** A stored event and a feed row commit together, so the feed's append is the wake-up. */
  onFeedAppended(handler: () => void): () => void;
  warn(message: string, fields: Record<string, unknown>): void;
}

interface EventRow {
  id: string;
  seq: number;
  at: number;
  name: EventName;
  principal: string;
  payload: string;
}

/**
 * A row that does not decode, or whose actor is another principal, is no event for anyone. Task
 * events describe their actor in an object, which is not a principal (L17 §5.1).
 */
function decode(row: EventRow): StoredEvent | undefined {
  const principal = PrincipalSchema.safeParse(row.principal);
  if (!principal.success) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(row.payload);
  } catch {
    return undefined;
  }
  const payload = parseEventPayload(row.name, json);
  if (!payload.success) return undefined;
  const actor = 'actor' in payload.data ? payload.data.actor : undefined;
  if (typeof actor === 'string' && actor !== row.principal) return undefined;
  const { id, seq, at, name } = row;
  return { id, seq, at, name, principal: principal.data, payload: payload.data } as StoredEvent;
}

export function createWorkEvents(deps: WorkEventsDeps): WorkEvents {
  const { db, cursors } = deps;
  const headOf = db.conn.prepare<[], number>('select coalesce(max(seq), 0) from events').pluck();
  const head = () => headOf.get() ?? 0;

  function build(consumer: EventConsumer) {
    const { name } = consumer;
    const page = db.conn.prepare(
      `select id, seq, at, name, principal, payload from events
        where seq > ? and name in (${consumer.events.map(() => '?').join(', ')})
        order by seq limit ${PAGE.toString()}`,
    );
    /** Failed attempts of the event the consumer stands at. */
    let attempts = 0;
    /** Writes that failed one after another because the database takes none. */
    let refused = 0;
    let cancelRetry: (() => void) | undefined;

    function retryLater(): void {
      // A stopped hub has nobody to call the consumer later. Its next start tries again.
      if (!off) return;
      const wait = Math.min(RETRY_MS * 2 ** refused, LONGEST_RETRY_MS);
      cancelRetry = deps.clock.setTimer(wait, () => {
        cancelRetry = undefined;
        drain();
      });
    }

    /** The newest event known to hold nothing for this consumer, so a drain reads no row twice. */
    let scanned = 0;
    /** An event was passed over and the rebuild that makes up for it failed. */
    let stale = false;

    function init(): boolean {
      try {
        db.write((tx) => {
          consumer.rebuild?.(tx);
          cursors.set(tx, name, head());
        });
        stale = false;
        return true;
      } catch (error) {
        deps.warn('event consumer could not rebuild', {
          consumer: name,
          error: error instanceof Error ? error.message : 'unknown',
        });
        return false;
      }
    }

    /** Nothing could be written, so the consumer stays where it is and looks again later. */
    function stay(error: unknown): false {
      deps.warn('event consumer waits, because nothing can be written', {
        consumer: name,
        error: error instanceof Error ? error.message : 'unknown',
      });
      refused += 1;
      retryLater();
      return false;
    }

    /** The event at the head of the page failed. False: it is tried again later. */
    function failed(event: StoredEvent, error: unknown): boolean {
      if (isUnwritable(error)) return stay(error);
      attempts += 1;
      const fields = {
        consumer: name,
        event: event.name,
        seq: event.seq,
        attempt: attempts,
        error: error instanceof Error ? error.message : 'unknown',
      };
      if (attempts < MAX_EVENT_ATTEMPTS) {
        deps.warn('event consumer will retry an event', fields);
        retryLater();
        return false;
      }
      const rebuilt = consumer.rebuild !== undefined && init();
      if (!rebuilt) {
        try {
          db.write((tx) => cursors.set(tx, name, event.seq));
        } catch (refusal) {
          // It is not passed over. It has one more attempt when the consumer looks again.
          attempts = MAX_EVENT_ATTEMPTS - 1;
          return stay(refusal);
        }
        stale = consumer.rebuild !== undefined;
      }
      attempts = refused = 0;
      deps.warn('event consumer passed over an event', fields);
      return true;
    }

    /**
     * Handles the events in their order, as many in a transaction as fit in a slice of time. Each
     * one is a part of it that fails alone, and the cursor moves to the last one that did not, so a
     * cut lies between two events (R5682). False: one is tried again later.
     */
    function handled(events: readonly StoredEvent[]): boolean {
      for (let at = 0; at < events.length;) {
        const from = at;
        let broken: { event: StoredEvent; error: unknown } | undefined;
        try {
          db.write((tx) => {
            const over = slice(deps.clock);
            let done: number | undefined;
            for (let event = events[at]; event; event = events[at]) {
              const current = event;
              try {
                attempt(tx, () => consumer.handle(current, tx));
              } catch (error) {
                if (!tx.conn.inTransaction) throw error;
                broken = { event, error };
                break;
              }
              done = event.seq;
              at += 1;
              if (over()) break;
            }
            if (done !== undefined) {
              cursors.set(tx, name, done);
              attempts = 0;
            }
          });
        } catch (error) {
          // The transaction failed as a whole, so nothing of the slice is there.
          at = from;
          broken = { event: events[at] as StoredEvent, error };
        }
        if (!broken) {
          refused = 0;
          continue;
        }
        if (!failed(broken.event, broken.error)) return false;
        at += 1;
      }
      return true;
    }

    return {
      stop(): void {
        cancelRetry?.();
        cancelRetry = undefined;
      },
      /** True when it handled something, so another pass may find more. */
      step(): boolean {
        if (cancelRetry) return false;
        if (cursors.get(name) === undefined && !init()) return false;
        if (stale && head() > scanned) init();
        const from = Math.max(cursors.get(name) ?? 0, scanned);
        // Read before the page: a handler may store events of its own.
        const end = head();
        if (end <= from) return false;
        const rows = page.all(from, ...consumer.events) as EventRow[];
        const events = rows.flatMap((row) => decode(row) ?? []);
        if (!handled(events)) return false;
        scanned = rows.length < PAGE ? end : (rows.at(-1)?.seq ?? end);
        return rows.length > 0;
      },
      /** Its position limits the event trim, also when it never reads the newest events. */
      toHead(): void {
        const at = cursors.get(name);
        // Without a position it was never built, and a position would say that it was.
        if (at === undefined || attempts > 0 || cancelRetry || at >= head()) return;
        try {
          db.write((tx) => cursors.set(tx, name, head()));
        } catch (error) {
          // Only the trim waits for this, and the next event moves it too.
          deps.warn('event consumer could not move its position', {
            consumer: name,
            error: error instanceof Error ? error.message : 'unknown',
          });
        }
      },
    };
  }

  const consumers: ReturnType<typeof build>[] = [];
  let off: (() => void) | undefined;
  let draining = false;

  function drain(): void {
    if (draining) return;
    draining = true;
    try {
      while (consumers.map((consumer) => consumer.step()).some(Boolean));
    } finally {
      draining = false;
    }
  }

  function catchUp(): void {
    drain();
    for (const consumer of consumers) consumer.toHead();
  }

  return {
    consume(consumer) {
      consumers.push(build(consumer as unknown as EventConsumer));
      if (off) catchUp();
    },
    start() {
      off?.();
      off = deps.onFeedAppended(drain);
      catchUp();
    },
    stop() {
      off?.();
      off = undefined;
      for (const consumer of consumers) consumer.stop();
    },
    drain,
  };
}
