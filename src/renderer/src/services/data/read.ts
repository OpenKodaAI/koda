import { KodaError } from '@koda/contracts/errors';
import { LEGACY_UNAVAILABLE } from '../legacy/unavailable';
import type { CommandPath, InputOf, OutputOf, QueryPath } from '../procedures';
import type { CacheEntry } from './entry';
import type { QueryCache } from './query-cache';
import { getDataLayer } from './runtime';

/** Reads of one entry a loader waits for before it calls the Core directly (L30 §5.6). */
const MAX_READS = 5;

/**
 * A query outside React (loaders that combine several sources): the cached value when it is
 * fresh, else a fetch through the cache. Rejects with the entry's error, or `rpc.not_found`
 * (detail `legacy-unavailable`) when the procedure is not served.
 */
export async function readQuery<P extends QueryPath>(
  path: P,
  input: InputOf<P>,
): Promise<OutputOf<P>> {
  const layer = getDataLayer();
  if (path === 'agents.draft') {
    return (await layer.readAfterWrites(path, input, 'agents.saveDraft')) as OutputOf<P>;
  }
  const entry = layer.cache.entry(path, input);
  if (entry.status === 'ready' && !entry.stale) return entry.data as OutputOf<P>;
  return (await settled(layer.cache, entry)) as OutputOf<P>;
}

/** What the Core says now, after `write` to the same thing has answered. The cache takes it too. */
export async function readAfter<P extends QueryPath>(
  path: P,
  input: InputOf<P>,
  write: CommandPath,
): Promise<OutputOf<P>> {
  const layer = getDataLayer();
  const value = (await layer.readAfterWrites(path, input, write)) as OutputOf<P>;
  layer.cache.seed(path, input, value);
  return value;
}

/**
 * Starts a read and waits until the entry holds a current value or a final error. The
 * subscription lets the cache's own debounce and retries drive the reads in between.
 */
function settled(cache: QueryCache, entry: CacheEntry): Promise<unknown> {
  const { path, input } = entry;
  return new Promise((resolve, reject) => {
    let release = () => {};
    let done = false;
    let reads = 0;
    let request: number | undefined;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      release();
      entry.onDrop.delete(drop);
      settle();
    };
    const drop = () => finish(() => reject(new KodaError('rpc.cancelled')));
    const check = () => {
      if (done) return;
      if (entry.inflight) {
        if (entry.requestSeq === request) return;
        request = entry.requestSeq;
        reads += 1;
        // Changes keep arriving faster than a read completes. Take one answer as it comes.
        if (reads > MAX_READS) finish(() => resolve(cache.direct(path, input)));
        return;
      }
      if (entry.retryTimer !== undefined) return;
      if (entry.status === 'unavailable')
        finish(() => reject(new KodaError('rpc.not_found', { detail: LEGACY_UNAVAILABLE })));
      else if (entry.status === 'ready' && !entry.stale) finish(() => resolve(entry.data));
      else if (entry.stale && entry.refetchTimer !== undefined) return;
      else if (entry.status === 'error') finish(() => reject(entry.error));
      else void cache.refetch(entry.key);
    };
    entry.onDrop.add(drop);
    void cache.prefetch(path, input);
    release = cache.subscribe(path, input, check);
    if (done) release();
    else check();
  });
}
