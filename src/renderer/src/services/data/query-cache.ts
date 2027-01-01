import { FRAME_SNAPSHOT_LIFETIME_MS } from '@koda/contracts/security/frame-csp';
import { KodaError, toKodaError } from '@koda/contracts/errors';
import { topicsOf, type ProcedurePath } from '../procedures';
import type { Timers } from '../transport/types';
import { isPage, snapshotOf, type CacheEntry, type Page, type PendingPatch } from './entry';
import { queryKey } from './keys';
import { isEntityTopicOf, itemMatches, parseEntryTopics, type FeedItem } from './topic-match';

/** What the cache needs from the data layer. */
export interface CacheHost {
  /** Calls a query once the connection is ready; rejects with a `KodaError`. */
  call(
    path: ProcedurePath,
    input: unknown,
    onDispatch?: () => void,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** `false` when the connection is ready and `hello.capabilities` lacks the procedure. */
  isAvailable(path: ProcedurePath): boolean;
  timers: Timers;
}

/** L30 §2.1 and §5.4 rule 8 numbers. */
export const CACHE_LIMITS = {
  maxEntries: 500,
  gcAfterMs: 5 * 60_000,
  refetchDebounceMs: 50,
  retryDelaysMs: [500, 1_000, 2_000],
  maxPagesRefetched: 10,
  resyncConcurrency: 6,
} as const;

/**
 * The renderer's query cache (L30 §2.1, §5.6): one entry per `(path, input)`, shared by every
 * subscriber, invalidated by change-feed topics, patched by optimistic commands.
 */
export class QueryCache {
  private readonly detailed = new Set([
    'memory.get',
    'knowledge.get',
    'artifacts.get',
    'skills.get',
    'mcp.getServer',
    'code.getRepo',
    'integrations.get',
    'automations.get',
  ]);
  private readonly runtimeViews = new Set<ProcedurePath>([
    'runtimes.list',
    'runtimes.capabilities',
    'providers.subscriptionOptions',
    'guardrails.enforcement',
    'sessions.list',
    'conversations.list',
    'conversations.get',
  ]);
  private readonly progress = new Set([
    'context.usage',
    'knowledge.list',
    'knowledge.docs',
    'knowledge.get',
    'memory.embeddingStatus',
  ]);
  /** Queries of one keystroke each: the answer to an older one is work for nobody (L25 §5.1). */
  private readonly typed = new Set<ProcedurePath>(['search.query', 'search.inConversation']);
  private readonly entries = new Map<string, CacheEntry>();
  private patchIds = 0;

  constructor(private readonly host: CacheHost) {}

  get size(): number {
    return this.entries.size;
  }

  peek(key: string): CacheEntry | undefined {
    const entry = this.entries.get(key);
    if (entry?.expiresAt !== undefined && this.host.timers.now() >= entry.expiresAt)
      return undefined;
    return entry;
  }

  all(): CacheEntry[] {
    return [...this.entries.values()];
  }

  entry(path: ProcedurePath, input: unknown): CacheEntry {
    const key = queryKey(path, input);
    const found = this.peek(key);
    if (found) return found;
    const expired = this.entries.get(key);
    if (expired) this.remove(expired);
    const entry: CacheEntry = {
      key,
      path,
      input,
      topics: parseEntryTopics(topicsOf(path, input)),
      status: 'loading',
      data: undefined,
      error: undefined,
      stale: false,
      fetchedAt: 0,
      subscribers: 0,
      releasedAt: this.host.timers.now(),
      pages: [],
      pending: [],
      requestSeq: 0,
      inflight: false,
      overtaken: false,
      serverVersion: 0,
      lastUsed: this.host.timers.now(),
      attempt: 0,
      retryTimer: undefined,
      refetchTimer: undefined,
      listeners: new Set(),
      onDrop: new Set(),
      snapshot: {
        status: 'loading',
        data: undefined,
        error: undefined,
        refetching: false,
        pages: [],
      },
    };
    this.entries.set(key, entry);
    this.sweep();
    return entry;
  }

  /** A mounted hook starts using the entry; fetches it when missing or stale. */
  subscribe(path: ProcedurePath, input: unknown, listener: () => void): () => void {
    const entry = this.entry(path, input);
    entry.subscribers += 1;
    entry.releasedAt = null;
    entry.lastUsed = this.host.timers.now();
    entry.listeners.add(listener);
    this.ensureFresh(entry);
    return () => {
      entry.listeners.delete(listener);
      entry.subscribers = Math.max(0, entry.subscribers - 1);
      if (entry.subscribers > 0) return;
      entry.releasedAt = this.host.timers.now();
      this.abandon(entry);
    };
  }

  /** Stops the call of a typed query that nobody waits for. A later subscriber asks again. */
  private abandon(entry: CacheEntry): void {
    if (!entry.controller || !entry.inflight) return;
    entry.requestSeq += 1;
    entry.inflight = false;
    entry.stale = entry.status !== 'loading';
    entry.controller.abort();
    entry.controller = undefined;
  }

  /** Fetches the entry if it has no value yet or is stale (and is not fetching). */
  ensureFresh(entry: CacheEntry): void {
    if (!this.host.isAvailable(entry.path)) {
      if (entry.status !== 'unavailable') {
        entry.status = 'unavailable';
        this.notify(entry);
      }
      return;
    }
    if (entry.status === 'unavailable') entry.status = 'loading';
    if (entry.inflight) return;
    if (entry.status === 'loading' || entry.stale) void this.fetch(entry);
  }

  /** Fills the cache without a subscriber (L30 §3 `prefetch`). */
  prefetch(path: ProcedurePath, input: unknown): Promise<void> {
    const entry = this.entry(path, input);
    if (!this.host.isAvailable(path)) return Promise.resolve();
    return this.fetch(entry);
  }

  /** One call whose answer no later change supersedes; it does not fill the cache. */
  direct(path: ProcedurePath, input: unknown): Promise<unknown> {
    return this.host.call(path, input);
  }

  /** Writes a server value (L30 §5.8 `seedCache`). */
  seed(path: ProcedurePath, input: unknown, value: unknown): void {
    this.write(this.entry(path, input), value);
  }

  refetch(key: string): Promise<void> {
    const entry = this.entries.get(key);
    return entry ? this.fetch(entry) : Promise.resolve();
  }

  /** Loads the page after the last one of a paged entry. */
  async fetchNext(key: string): Promise<void> {
    const entry = this.entries.get(key);
    const last = entry?.pages.at(-1);
    if (!entry || !last?.nextCursor || entry.inflight) return;
    const seq = ++entry.requestSeq;
    entry.inflight = true;
    entry.overtaken = entry.stale;
    this.notify(entry);
    try {
      const page = await this.host.call(entry.path, withCursor(entry.input, last.nextCursor));
      if (seq !== entry.requestSeq || !isPage(page)) return;
      entry.pages = [...entry.pages, page];
      entry.error = undefined;
      entry.serverVersion += 1;
    } catch (error) {
      if (seq === entry.requestSeq) entry.error = toKodaError(error);
    } finally {
      if (seq === entry.requestSeq) {
        entry.inflight = false;
        this.readAgain(entry);
      }
      this.notify(entry);
    }
  }

  /** The answer shows for now; what changed while it was on its way needs another read (R4745). */
  private readAgain(entry: CacheEntry): void {
    if (!entry.overtaken) return;
    entry.overtaken = false;
    this.invalidate(entry);
  }

  fetch(entry: CacheEntry): Promise<void> {
    const seq = ++entry.requestSeq;
    entry.inflight = true;
    entry.overtaken = false;
    if (entry.retryTimer !== undefined) this.host.timers.clearTimeout(entry.retryTimer);
    entry.retryTimer = undefined;
    if (entry.path === 'artifacts.frameUrl') this.resetGrant(entry);
    this.notify(entry);
    const pageCount = entry.pages.length;
    return this.load(entry, seq, pageCount).then(
      (value) => {
        if (seq !== entry.requestSeq) return;
        entry.inflight = false;
        entry.attempt = 0;
        if (Array.isArray(value) && value.every(isPage) && pageCount > 1) {
          this.writePages(entry, value as Page[]);
        } else {
          this.write(entry, value);
        }
        this.readAgain(entry);
      },
      (error: unknown) => {
        if (seq !== entry.requestSeq) return;
        entry.inflight = false;
        if (!this.host.isAvailable(entry.path)) {
          // The hello that arrived meanwhile does not list the procedure (§5.3).
          entry.status = 'unavailable';
          this.notify(entry);
          return;
        }
        const failure = toKodaError(error);
        const delay = CACHE_LIMITS.retryDelaysMs[entry.attempt];
        if (failure.retryable && delay !== undefined) {
          entry.attempt += 1;
          entry.retryTimer = this.host.timers.setTimeout(() => {
            entry.retryTimer = undefined;
            void this.fetch(entry);
          }, delay);
          return;
        }
        entry.attempt = 0;
        entry.status = 'error';
        entry.error = failure;
        this.notify(entry);
        this.readAgain(entry);
      },
    );
  }

  private load(entry: CacheEntry, seq: number, count: number): Promise<unknown> {
    if (entry.path === 'artifacts.frameUrl') return this.loadFrame(entry, seq);
    if (count > 1 && count <= CACHE_LIMITS.maxPagesRefetched) return this.loadPages(entry, count);
    if (!this.typed.has(entry.path)) return this.host.call(entry.path, entry.input);
    entry.controller = new AbortController();
    return this.host.call(entry.path, entry.input, undefined, entry.controller.signal);
  }

  private async loadFrame(entry: CacheEntry, seq: number) {
    // Time spent waiting for a usable port does not consume the new grant.
    let expiresAt = 0;
    const value = await this.host.call(entry.path, entry.input, () => {
      if (seq !== entry.requestSeq) throw new KodaError('rpc.cancelled');
      expiresAt = this.host.timers.now() + FRAME_SNAPSHOT_LIFETIME_MS;
    });
    if (this.host.timers.now() >= expiresAt) throw new KodaError('rpc.timeout');
    if (seq === entry.requestSeq) entry.expiresAt = expiresAt;
    return value;
  }

  private resetGrant(entry: CacheEntry): void {
    entry.status = 'loading';
    entry.data = undefined;
    entry.error = undefined;
    delete entry.expiresAt;
  }

  /** Every page up to `count`, in order; resolves the list. */
  private async loadPages(entry: CacheEntry, count: number): Promise<Page[]> {
    const pages: Page[] = [];
    let cursor: string | null | undefined;
    for (let i = 0; i < count; i += 1) {
      const input = i === 0 ? entry.input : withCursor(entry.input, cursor ?? '');
      const page = await this.host.call(entry.path, input);
      if (!isPage(page)) break;
      pages.push(page);
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return pages;
  }

  private write(entry: CacheEntry, value: unknown): void {
    entry.data = value;
    entry.pages = isPage(value) ? [value] : [];
    this.committed(entry);
  }

  private writePages(entry: CacheEntry, pages: Page[]): void {
    entry.pages = pages;
    entry.data = pages[0];
    this.committed(entry);
  }

  private committed(entry: CacheEntry): void {
    entry.status = 'ready';
    entry.error = undefined;
    entry.stale = false;
    entry.fetchedAt = this.host.timers.now();
    entry.serverVersion += 1;
    this.notify(entry);
  }

  /** A feed item marks matching entries stale; mounted ones refetch after 50 ms (L30 §5.6). */
  applyFeedItem(item: FeedItem): void {
    for (const entry of this.entries.values()) {
      if (!entry.topics.some((topic) => itemMatches(topic, item))) continue;
      if (item.op === 'delete' && entry.topics.some((topic) => isEntityTopicOf(topic, item))) {
        entry.requestSeq += 1;
        entry.inflight = false;
        this.write(entry, undefined);
        continue;
      }
      this.invalidate(entry);
    }
  }

  /** Marks one entry stale and schedules its refetch when it has subscribers. */
  invalidate(entry: CacheEntry): void {
    entry.stale = true;
    entry.overtaken = entry.inflight;
    if (
      entry.inflight &&
      (entry.path === 'profile.get' ||
        entry.path.startsWith('code.') ||
        entry.path === 'mcp.getServer' ||
        entry.path === 'mcp.appAvailable' ||
        this.runtimeViews.has(entry.path) ||
        this.progress.has(entry.path))
    ) {
      entry.requestSeq++;
      entry.inflight = false;
    }
    if (entry.subscribers === 0 || entry.refetchTimer !== undefined) return;
    entry.refetchTimer = this.host.timers.setTimeout(
      () => {
        entry.refetchTimer = undefined;
        if (entry.subscribers > 0) this.ensureFresh(entry);
      },
      this.progress.has(entry.path) ? 500 : CACHE_LIMITS.refetchDebounceMs,
    );
  }

  /** Entries whose topics include the collection topic `collection` (command confirm, §5.4). */
  invalidateCollection(collection: string): void {
    for (const entry of this.entries.values()) {
      if (entry.topics.some((t) => t.form === 'collection' && t.collection === collection)) {
        this.invalidate(entry);
      }
    }
  }

  /**
   * Resync (L30 §5.5 step 4): every entry stale; mounted ones refetched most recently used first
   * with at most 6 requests in flight; the rest dropped.
   */
  async resync(): Promise<void> {
    const mounted: CacheEntry[] = [];
    for (const entry of [...this.entries.values()]) {
      entry.stale = true;
      if (entry.subscribers > 0) mounted.push(entry);
      else this.remove(entry);
    }
    mounted.sort((a, b) => b.lastUsed - a.lastUsed);
    const queue = mounted.filter((entry) => this.host.isAvailable(entry.path));
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await this.fetch(next);
    };
    await Promise.all(Array.from({ length: CACHE_LIMITS.resyncConcurrency }, worker));
  }

  /** Re-checks every mounted entry against new capabilities (after hello). */
  recheckAvailability(): void {
    for (const entry of this.entries.values()) {
      if (entry.subscribers > 0 || entry.status === 'unavailable') this.ensureFresh(entry);
    }
  }

  /** An IPC port owns its grants even if the next hello has the same data and feed head. */
  dropFrameGrants(): void {
    for (const entry of this.entries.values()) {
      if (entry.path !== 'artifacts.frameUrl' && entry.path !== 'mcp.appAvailable') continue;
      if (entry.subscribers === 0) {
        this.remove(entry);
        continue;
      }
      // Keep waiting subscribers attached. The new hello checks capabilities before loading.
      this.cancel(entry);
      this.resetGrant(entry);
      this.notify(entry);
    }
  }

  /** Drops everything (a different data set, L30 §5.5 step 1). */
  clear(): void {
    for (const entry of [...this.entries.values()]) this.remove(entry);
  }

  /**
   * The confirmed value of a command replaces every cached copy of the entity (L30 §5.4 rule 4):
   * entries whose value is the entity, list rows with its id, and `{ conversation }` details.
   */
  replaceEntity(value: unknown): void {
    const id = idOf(value);
    if (id === undefined) return;
    for (const entry of this.entries.values()) {
      if (this.detailed.has(entry.path) && idOf(entry.data) === id) {
        this.invalidate(entry);
        continue;
      }
      const next = replaceIn(entry.data, id, value);
      if (next === entry.data) continue;
      entry.data = next;
      if (entry.pages.length > 0)
        entry.pages = entry.pages.map((page) => replaceIn(page, id, value) as Page);
      this.notify(entry);
    }
  }

  /** Applies an optimistic update to an existing entry (L30 §5.4 rule 2). */
  patch(key: string, update: (previous: unknown) => unknown): PendingPatch | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.status !== 'ready') return undefined;
    const patch: PendingPatch = {
      id: ++this.patchIds,
      key,
      previous: entry.data,
      version: entry.serverVersion,
    };
    entry.pending.push(patch);
    entry.data = update(entry.data);
    if (entry.pages.length > 0 && isPage(entry.data))
      entry.pages = [entry.data, ...entry.pages.slice(1)];
    this.notify(entry);
    return patch;
  }

  /** The command is confirmed: the patch stops being pending. */
  settle(patch: PendingPatch): void {
    const entry = this.entries.get(patch.key);
    if (entry) entry.pending = entry.pending.filter((p) => p.id !== patch.id);
  }

  /**
   * Restores the value before the patch, unless newer server data overwrote the entry since; then
   * the entry is refetched instead (L30 §4.2).
   */
  rollback(patch: PendingPatch): void {
    const entry = this.entries.get(patch.key);
    if (!entry) return;
    this.settle(patch);
    if (entry.serverVersion === patch.version) {
      entry.data = patch.previous;
      if (entry.pages.length > 0 && isPage(entry.data))
        entry.pages = [entry.data, ...entry.pages.slice(1)];
      this.notify(entry);
    } else {
      this.invalidate(entry);
    }
  }

  /** Drops released entries after 5 min and keeps at most 500 (LRU among released). */
  sweep(): void {
    const now = this.host.timers.now();
    for (const entry of [...this.entries.values()]) {
      if (
        entry.subscribers === 0 &&
        entry.releasedAt !== null &&
        now - entry.releasedAt >= CACHE_LIMITS.gcAfterMs
      ) {
        this.remove(entry);
      }
    }
    if (this.entries.size <= CACHE_LIMITS.maxEntries) return;
    const released = [...this.entries.values()]
      .filter((entry) => entry.subscribers === 0)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of released) {
      if (this.entries.size <= CACHE_LIMITS.maxEntries) break;
      this.remove(entry);
    }
  }

  private cancel(entry: CacheEntry): void {
    if (entry.retryTimer !== undefined) this.host.timers.clearTimeout(entry.retryTimer);
    if (entry.refetchTimer !== undefined) this.host.timers.clearTimeout(entry.refetchTimer);
    entry.retryTimer = undefined;
    entry.refetchTimer = undefined;
    entry.requestSeq += 1;
    entry.inflight = false;
    entry.attempt = 0;
  }

  private remove(entry: CacheEntry): void {
    this.cancel(entry);
    this.entries.delete(entry.key);
    for (const drop of [...entry.onDrop]) drop();
  }

  notify(entry: CacheEntry): void {
    entry.snapshot = snapshotOf(entry);
    for (const listener of [...entry.listeners]) listener();
  }
}

function withCursor(input: unknown, cursor: string): unknown {
  return { ...(typeof input === 'object' && input !== null ? input : {}), cursor };
}

function idOf(value: unknown): string | undefined {
  const id = (value as { id?: unknown } | null)?.id;
  return typeof value === 'object' && typeof id === 'string' ? id : undefined;
}

function replaceIn(data: unknown, id: string, value: unknown): unknown {
  if (typeof data !== 'object' || data === null) return data;
  if (idOf(data) === id) return value;
  const record = data as Record<string, unknown>;
  if (Array.isArray(record['items'])) {
    const items = record['items'] as unknown[];
    const index = items.findIndex((item) => idOf(item) === id);
    if (index < 0) return data;
    return { ...record, items: items.map((item, i) => (i === index ? value : item)) };
  }
  if (idOf(record['conversation']) === id) return { ...record, conversation: value };
  return data;
}
