import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { KodaError } from '@koda/contracts/errors';
import type { InputOf, OutputOf, QueryPath } from '../procedures';
import type { DataLayer } from './data-layer';
import type { Page, QuerySnapshot, QueryStatus } from './entry';
import { useDataLayer } from './hooks';
import { queryKey } from './keys';
import { getDataLayer } from './runtime';

type ItemOf<P extends QueryPath> = OutputOf<P> extends { items: (infer I)[] } ? I : never;

export interface PagedPart<I> {
  status: QueryStatus;
  items: I[];
  hasMore: boolean;
  /** A page or a refresh is on its way. */
  fetching: boolean;
  error: KodaError | undefined;
  fetchNext: () => Promise<void>;
  refetch: () => Promise<void>;
}

const LOADING: QuerySnapshot = {
  status: 'loading',
  data: undefined,
  error: undefined,
  refetching: false,
  pages: [],
};

/** The snapshots of several cache entries as one external store: the array changes with a member. */
function entriesOf(layer: DataLayer, path: QueryPath, inputs: readonly unknown[]) {
  const keys = inputs.map((input) => queryKey(path, input));
  let last: QuerySnapshot[] = [];
  return {
    keys,
    subscribe: (onChange: () => void) => {
      const stops = inputs.map((input) => layer.cache.subscribe(path, input, onChange));
      return () => stops.forEach((stop) => stop());
    },
    snapshot: () => {
      const next = keys.map((key) => layer.cache.peek(key)?.snapshot ?? LOADING);
      const same = next.length === last.length && next.every((item, i) => item === last[i]);
      if (!same) last = next;
      return last;
    },
  };
}

/**
 * `usePagedQuery` for a number of lists that is only known at run time, such as one per board
 * column (L30 §3). Each input keeps its own cache entry, pages and errors.
 */
export function usePagedQueries<P extends QueryPath>(
  path: P,
  inputs: readonly InputOf<P>[],
): PagedPart<ItemOf<P>>[] {
  const layer = useDataLayer();
  const joined = inputs.map((input) => queryKey(path, input)).join('\n');
  const entries = useMemo(
    () => entriesOf(layer, path, inputs),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `joined` covers `inputs`
    [layer, path, joined],
  );
  const snapshots = useSyncExternalStore(entries.subscribe, entries.snapshot);
  const fetchNext = useCallback((key: string) => layer.cache.fetchNext(key), [layer]);
  const refetch = useCallback((key: string) => layer.cache.refetch(key), [layer]);
  return useMemo(
    () =>
      snapshots.map((snapshot, index) => {
        const key = entries.keys[index] ?? '';
        const pages = snapshot.pages as readonly Page<ItemOf<P>>[];
        return {
          status: snapshot.status,
          items: pages.flatMap((page) => page.items),
          hasMore: Boolean(pages.at(-1)?.nextCursor),
          fetching: snapshot.refetching,
          error: snapshot.error,
          fetchNext: () => fetchNext(key),
          refetch: () => refetch(key),
        };
      }),
    [snapshots, entries, fetchNext, refetch],
  );
}

/** Reads the mounted entries of a procedure again; resolves once they hold the newest answer. */
export async function refetchMounted(path: QueryPath): Promise<void> {
  const { cache } = getDataLayer();
  const mounted = cache.all().filter((entry) => entry.path === path && entry.subscribers > 0);
  await Promise.all(mounted.map((entry) => cache.refetch(entry.key)));
}
