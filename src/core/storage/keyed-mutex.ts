/**
 * In-process named mutual exclusion (L02 §2.2 "Named mutual exclusion", §5.6 per-hash mutex).
 * `kernel/mutex` is P1's and not in the kernel yet; this is the storage module's own until then.
 */
export interface KeyedMutex {
  run<T>(key: string, fn: () => Promise<T> | T): Promise<T>;
}

export function createKeyedMutex(): KeyedMutex {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
      const previous = tails.get(key) ?? Promise.resolve();
      const result = previous.then(fn, fn);
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, tail);
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return result;
    },
  };
}
