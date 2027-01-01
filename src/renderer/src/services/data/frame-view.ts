import type { QuerySnapshot } from './entry';
import type { QueryCache } from './query-cache';

/** An already loaded page owns its document. Only a new mount or Refresh needs a grant. */
export function frameView(cache: QueryCache, key: string, input: unknown) {
  let snapshot: QuerySnapshot | undefined;
  let release: (() => void) | undefined;
  let notify: (() => void) | undefined;

  function detach() {
    release?.();
    release = undefined;
  }

  function update() {
    const next = cache.peek(key)?.snapshot;
    if (!release || !next || next.status === 'loading' || next.refetching) return;
    // A failed refresh must leave an interactive page and any local edits in place.
    snapshot = next.status === 'ready' ? next : { ...next, data: snapshot?.data };
    if (snapshot.data !== undefined) detach();
    notify?.();
  }

  function watch() {
    release ??= cache.subscribe('artifacts.frameUrl', input, update);
    update();
  }

  return {
    snapshot: () => snapshot,
    subscribe(onChange: () => void) {
      notify = onChange;
      if (snapshot?.data === undefined || snapshot.refetching) watch();
      return () => {
        notify = undefined;
        detach();
      };
    },
    async refetch() {
      if (!notify || snapshot?.refetching) return;
      if (snapshot?.data !== undefined) snapshot = { ...snapshot, refetching: true };
      else snapshot = undefined;
      notify();
      const request = cache.prefetch('artifacts.frameUrl', input);
      watch();
      await request;
    },
  };
}
