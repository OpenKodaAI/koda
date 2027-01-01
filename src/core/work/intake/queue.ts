/**
 * Work on one account happens one after the other: a delivery and a poll of the same item must not
 * compare themselves with the same stored state (L18 §5.7.3).
 */
export interface AccountQueue {
  run<T>(account: { source: string; account_id: string }, work: () => Promise<T>): Promise<T>;
}

export function createAccountQueue(): AccountQueue {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run({ source, account_id }, work) {
      const key = `${source}:${account_id}`;
      const result = (tails.get(key) ?? Promise.resolve()).then(work, work);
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
