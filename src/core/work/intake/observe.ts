import type { FieldValue, ItemChange, SourceDefinition, VendorItem } from './ports';

/** What an observation of an item says next to the last one (L18 §5.7.3 step 3). No side effects. */

export interface StoredItem {
  fields: Readonly<Record<string, FieldValue>>;
  version: string | null;
  changeSeq: number;
  updatedAt: number;
}

export type Observation =
  /** Older than what is stored: it changes nothing. */
  | { kind: 'stale' }
  /** The vendor sends no version, so a delivery may be a late one. The item is read again. */
  | { kind: 'reread' }
  | {
      kind: 'take';
      changes: readonly ItemChange[];
      next: StoredItem;
      previousObservedAt: number | null;
    };

/** A creation or a message. A name that the source does not list may stand for one. */
export const isCreation = (source: SourceDefinition | undefined, event: string): boolean =>
  (source?.events.find(({ name }) => name === event)?.created ?? source?.anyEvent) === true;

/** `<time>` or `<time>:<change id>`. Ids that are no numbers have no order. */
export function compareVersions(a: string, b: string): number {
  const [aTime = '', aId = ''] = a.split(':', 2);
  const [bTime = '', bId = ''] = b.split(':', 2);
  const byTime = Number(aTime) - Number(bTime);
  if (byTime !== 0) return byTime;
  const numbers = /^\d+$/.test(aId) && /^\d+$/.test(bId);
  return numbers ? Number(aId) - Number(bId) : 0;
}

function changesOf(
  before: Readonly<Record<string, FieldValue>>,
  after: Readonly<Record<string, FieldValue>>,
): ItemChange[] {
  return Object.entries(after).flatMap(([field, to]) => {
    const from = before[field];
    return from === undefined || from === to ? [] : [{ field, from, to }];
  });
}

export function observe(
  stored: StoredItem | undefined,
  item: VendorItem,
  { now, late }: { now: number; /** It may show an earlier state. */ late: boolean },
): Observation {
  const { state, version } = item;
  if (!stored) {
    // Only the vendor's own record can tell what an item was before the first look at it.
    const changes = item.previous ? changesOf(item.previous, state) : [];
    return {
      kind: 'take',
      changes,
      next: {
        fields: state,
        version,
        changeSeq: changes.length > 0 ? 1 : 0,
        updatedAt: now,
      },
      previousObservedAt: null,
    };
  }
  if (version !== null && stored.version !== null && compareVersions(version, stored.version) < 0)
    return { kind: 'stale' };
  const changes = changesOf(stored.fields, state);
  if (version === null && late && changes.length > 0) return { kind: 'reread' };
  return {
    kind: 'take',
    changes,
    next: {
      fields: { ...stored.fields, ...state },
      version: version ?? stored.version,
      changeSeq: stored.changeSeq + (changes.length > 0 ? 1 : 0),
      updatedAt: now,
    },
    previousObservedAt: stored.updatedAt,
  };
}
