import type { ParsedTopic } from '@koda/contracts/topics';
import type { KodaError } from '@koda/contracts/errors';
import type { ProcedurePath } from '../procedures';

/** L30 §2.1 `status`; `unavailable` = the procedure is absent from `hello.capabilities`. */
export type QueryStatus = 'loading' | 'ready' | 'error' | 'unavailable';

/** One page of a paged query (L00 §4.3). */
export interface Page<T = unknown> {
  items: T[];
  nextCursor: string | null;
}

export function isPage(value: unknown): value is Page {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as Page).items) &&
    'nextCursor' in value
  );
}

/** What hooks read; a new object on every change (for `useSyncExternalStore`). */
export interface QuerySnapshot<T = unknown> {
  status: QueryStatus;
  data: T | undefined;
  error: KodaError | undefined;
  /** A refetch is running while earlier data stays visible. */
  refetching: boolean;
  /** Every loaded page (paged queries); `[]` otherwise. */
  pages: readonly Page[];
}

/** An optimistic patch not yet confirmed (L30 §2.1 `pending`, §5.4). */
export interface PendingPatch {
  id: number;
  key: string;
  /** The value before the patch: restored on rollback when nothing newer arrived since. */
  previous: unknown;
  /** `serverVersion` of the entry when the patch was applied. */
  version: number;
}

/** A query cache entry (L30 §2.1). */
export interface CacheEntry {
  key: string;
  path: ProcedurePath;
  input: unknown;
  topics: ParsedTopic[];
  status: QueryStatus;
  data: unknown;
  error: KodaError | undefined;
  stale: boolean;
  fetchedAt: number;
  expiresAt?: number;
  /** Of a query that is dropped when nobody waits for it any more (`query-cache.ts`). */
  controller?: AbortController | undefined;
  subscribers: number;
  releasedAt: number | null;
  pages: Page[];
  pending: PendingPatch[];
  /** Internal: request sequence (a stale response never overwrites a newer one). */
  requestSeq: number;
  inflight: boolean;
  /** Internal: a change arrived while a request was on its way, so its answer may be old. */
  overtaken: boolean;
  /** Internal: bumped on every value written from the server (rollback check). */
  serverVersion: number;
  /** Internal: last subscribe/read time, for "most recently used first" and the LRU. */
  lastUsed: number;
  attempt: number;
  retryTimer: unknown;
  refetchTimer: unknown;
  listeners: Set<() => void>;
  /** Internal: loaders to reject when the entry leaves the cache. */
  onDrop: Set<() => void>;
  snapshot: QuerySnapshot;
}

export function snapshotOf(entry: CacheEntry): QuerySnapshot {
  return {
    status: entry.status,
    data: entry.data,
    error: entry.error,
    refetching: entry.inflight && entry.status === 'ready',
    pages: entry.pages,
  };
}
