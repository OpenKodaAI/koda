import type { EventPayload } from '@koda/contracts/events';
import { publishEvent, type WriteTx } from '../../db';
import { toIso } from '../../kernel';
import { envelopeOf, rowFields } from './envelope';
import { isCreation, observe, type StoredItem } from './observe';
import type {
  EventIntakeDeps,
  EventResource,
  ItemChange,
  SourceDefinition,
  VendorEvent,
  VendorItem,
} from './ports';
import { hasKey, readItem, takeKey, writeItem, type Via } from './store';
import type { VendorWrites } from './writes';

/**
 * From what a source saw to stored events (L18 §5.7.3). The payload files are written first. Then
 * one transaction keeps the item, the key and the event, so none of them exists without the others.
 */

export interface StageOptions {
  via: Via;
  /** Whether anybody asked for the event. */
  wanted(name: string): boolean;
  /** Reads an item again, for a delivery that may be a late one. */
  reread?(itemId: string): Promise<VendorItem | null>;
}

interface NewEvent {
  key: string;
  owner: string;
  blobId: string;
  payload: Omit<EventPayload<'integration.event_received'>, 'payloadBlobId'>;
}

export interface Staged {
  resource: EventResource;
  via: Via;
  items: ReadonlyMap<string, StoredItem>;
  events: readonly NewEvent[];
}

const RECEIVER = 'desktop';
const STAGE = 'stage:';

export function createRecorder(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'ids' | 'publisher' | 'payloads' | 'feed'> & {
    sourceOf(source: string): SourceDefinition | undefined;
    writes: Pick<VendorWrites, 'causeOf'>;
  },
) {
  const { db, clock, payloads } = deps;

  function nameOf(source: string, change: ItemChange): string | null {
    return deps.sourceOf(source)?.changed?.(change) ?? null;
  }

  function keyOf(item: VendorItem, change: ItemChange, seq: number): string {
    const version = item.changeIds?.[change.field];
    const base = `${item.item.kind}:${item.item.id}:${change.field}`;
    return version === undefined ? `${base}:${RECEIVER}:${seq}` : `${base}:${version}`;
  }

  async function stage(
    resource: EventResource,
    observed: readonly VendorEvent[],
    { via, wanted, reread }: StageOptions,
  ): Promise<Staged> {
    const { source, accountId } = resource;
    const items = new Map<string, StoredItem>();
    const events: NewEvent[] = [];
    const keys = new Set<string>();

    async function add(
      event: VendorEvent,
      { name, key, previous }: { name: string; key: string; previous?: number | null },
    ): Promise<void> {
      if (!wanted(name) || keys.has(key) || hasKey(db.conn, resource, key)) return;
      keys.add(key);
      const now = clock.now();
      const created = event.kind === 'occurrence' && isCreation(deps.sourceOf(source), name);
      const cause = created
        ? deps.writes.causeOf(resource, {
            id: event.item.id,
            actorId: event.actor?.id ?? null,
            occurredAt: event.occurredAt ?? now,
            ...(event.causedByRunId === undefined ? {} : { runId: event.causedByRunId }),
          })
        : null;
      const envelope = envelopeOf(event, {
        source,
        accountId,
        name,
        observedAt: now,
        createdByKoda: cause !== null,
      });
      const owner = `${STAGE}${deps.ids.ulid()}`;
      const blobId = await payloads.put(owner, JSON.stringify(envelope));
      type Payload = NewEvent['payload'];
      events.push({
        key,
        owner,
        blobId,
        payload: {
          source,
          accountId: accountId as Payload['accountId'],
          name,
          dedupKey: key,
          resource: event.resource,
          via,
          fields: rowFields(event.fields),
          ...(cause && { causedByRunId: cause.runId as NonNullable<Payload['causedByRunId']> }),
          ...(cause?.automationId && {
            causedByAutomationId: cause.automationId as NonNullable<
              Payload['causedByAutomationId']
            >,
          }),
          ...(typeof previous === 'number' && { previousObservedAt: toIso(previous) }),
        },
      });
    }

    async function take(item: VendorItem, late: boolean): Promise<void> {
      const { id } = item.item;
      const stored = items.get(id) ?? readItem(db.conn, resource, id);
      const result = observe(stored, item, {
        now: clock.now(),
        late: late && reread !== undefined,
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'reread') {
        const fresh = await reread?.(id);
        // Gone at the vendor: the delivery alone proves nothing.
        if (fresh) await take(fresh, false);
        return;
      }
      items.set(id, result.next);
      for (const change of result.changes) {
        const name = nameOf(source, change);
        if (name !== null)
          await add(item, {
            name,
            key: keyOf(item, change, result.next.changeSeq),
            previous: result.previousObservedAt,
          });
      }
    }

    try {
      for (const event of observed) {
        if (event.kind === 'occurrence') await add(event, { name: event.event, key: event.key });
        else await take(event, via === 'webhook');
      }
    } catch (error) {
      abandon({ resource, via, items, events });
      throw error;
    }
    return { resource, via, items, events };
  }

  function abandon({ events }: Staged): void {
    if (events.length > 0)
      db.write((tx) => {
        for (const { blobId, owner } of events) payloads.drop(tx, blobId, owner);
      });
  }

  return {
    stage,
    abandon,
    /** How many events were new. */
    commit(tx: WriteTx, { resource, via, items, events }: Staged): number {
      const now = clock.now();
      let added = 0;
      for (const [id, item] of items) writeItem(tx.conn, resource, id, item);
      for (const { key, owner, blobId, payload } of events) {
        if (!hasKey(tx.conn, resource, key)) {
          publishEvent(deps.publisher, tx, 'integration.event_received', 'system', {
            ...payload,
            payloadBlobId: blobId as EventPayload<'integration.event_received'>['payloadBlobId'],
          });
          const eventId = tx.conn
            .prepare('select id from events order by seq desc limit 1')
            .pluck()
            .get() as string;
          takeKey(tx.conn, resource, { key, eventId, via, now });
          payloads.share(tx, blobId, eventId);
          added += 1;
        }
        payloads.drop(tx, blobId, owner);
      }
      // The durable consumers wake up with the feed (R4104).
      if (added > 0)
        deps.feed.append(tx, [{ topic: 'automations', entityId: null, op: 'invalidate' }]);
      return added;
    },
    /** Files whose event was never stored, or is trimmed by now. */
    sweep(): void {
      const known = db.conn.prepare('select 1 from events where id = ?');
      payloads.sweep((owner) => !owner.startsWith(STAGE) && known.get(owner) !== undefined);
    },
  };
}

export type Recorder = ReturnType<typeof createRecorder>;
