import type * as z from 'zod';
import type { InboxCounts, InboxFilter, InboxItem } from '@koda/contracts/entities/inbox';
import type { SearchResult } from '@koda/contracts/entities/search';
import type { Principal } from '@koda/contracts/principal';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { InboxListInputSchema, SearchQueryInputSchema } from '@koda/contracts/rpc/search';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

type Out = KodaOutputs;

/**
 * Package P6 (L25, M1): `search.*` (`core/search`) and the `inbox.*` shell (`core/inbox`).
 */
export interface SearchFacade {
  search: {
    query(
      input: SearchQueryInput,
      principal: Principal,
      signal?: AbortSignal,
    ): MaybePromise<SearchResult>;
    rebuild(): MaybePromise<Out['search']['rebuild']>;
  };
  inbox: {
    list(
      input: InboxListInput,
      viewer: Principal,
    ): MaybePromise<{ items: InboxItem[]; nextCursor: string | null }>;
    counts(viewer: Principal): MaybePromise<InboxCounts>;
    latest(count: number | undefined, viewer: Principal): MaybePromise<InboxItem[]>;
    markRead(ids: readonly string[], read: boolean): MaybePromise<Out['inbox']['markRead']>;
    markAllRead(filter: InboxFilter): MaybePromise<Out['inbox']['markAllRead']>;
    clear(filter: InboxFilter): MaybePromise<Out['inbox']['clear']>;
    snooze(id: string, until: string | undefined): MaybePromise<Out['inbox']['snooze']>;
    unsnooze(id: string): MaybePromise<Out['inbox']['unsnooze']>;
  };
}

export type SearchQueryInput = z.output<typeof SearchQueryInputSchema>;
export type InboxListInput = z.output<typeof InboxListInputSchema>;

export function searchRoutes(os: Implementer, search: SearchFacade | undefined) {
  const s = search?.search;
  const i = search?.inbox;
  // Without the modules (a router built for a test), every handler stays the `rpc.not_found` stub.
  return {
    search: {
      query: os.search.query.handler(
        s
          ? ({ input, context, signal }) => s.query(input, context.principal, signal)
          : notImplemented('search.query'),
      ),
      rebuild: os.search.rebuild.handler(s ? () => s.rebuild() : notImplemented('search.rebuild')),
    },
    inbox: {
      list: os.inbox.list.handler(
        i ? ({ input, context }) => i.list(input, context.principal) : notImplemented('inbox.list'),
      ),
      counts: os.inbox.counts.handler(
        i ? ({ context }) => i.counts(context.principal) : notImplemented('inbox.counts'),
      ),
      latest: os.inbox.latest.handler(
        i
          ? ({ input, context }) => i.latest(input.count, context.principal)
          : notImplemented('inbox.latest'),
      ),
      markRead: os.inbox.markRead.handler(
        i ? ({ input }) => i.markRead(input.ids, input.read) : notImplemented('inbox.markRead'),
      ),
      markAllRead: os.inbox.markAllRead.handler(
        i ? ({ input }) => i.markAllRead(input.filter) : notImplemented('inbox.markAllRead'),
      ),
      clear: os.inbox.clear.handler(
        i ? ({ input }) => i.clear(input.filter) : notImplemented('inbox.clear'),
      ),
      snooze: os.inbox.snooze.handler(
        i ? ({ input }) => i.snooze(input.id, input.until) : notImplemented('inbox.snooze'),
      ),
      unsnooze: os.inbox.unsnooze.handler(
        i ? ({ input }) => i.unsnooze(input.id) : notImplemented('inbox.unsnooze'),
      ),
    },
  };
}
