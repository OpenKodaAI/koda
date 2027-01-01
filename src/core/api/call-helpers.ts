import type { StreamHandle } from './ports';

/** Helpers of the call interceptor: idempotency keys, stream ids and the stream release. */

export function idempotencyKeyOf(input: unknown): string | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  const key = (input as { idempotencyKey?: unknown }).idempotencyKey;
  return typeof key === 'string' ? key : undefined;
}

export function streamIdOf(input: unknown): string | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  const id = (input as { streamId?: unknown }).streamId;
  return typeof id === 'string' ? id : undefined;
}

export function isAsyncIterator(value: unknown): value is AsyncIterator<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { next?: unknown }).next === 'function' &&
    Symbol.asyncIterator in value
  );
}

/**
 * The stream's iterator, releasing its registry slot when it finishes. A failure of `next()` goes
 * through `wire`, so a stream's error keeps its code on every transport (oRPC sends any other
 * error of an event iterator as `INTERNAL_SERVER_ERROR`). `return()` aborts the
 * stream's signal first, so a generator suspended on an event wakes up and ends (an async
 * generator queues `return()` behind a pending `next()`).
 */
export function releasing(
  inner: AsyncIterator<unknown>,
  handle: StreamHandle,
  /** Maps a failure of `next()` to what crosses the wire (the call's error mapping). */
  wire: (error: unknown) => unknown = (error) => error,
): AsyncIterator<unknown> & AsyncIterable<unknown> {
  const finish = (): void => handle.release();
  return {
    async next() {
      try {
        const result = await inner.next();
        if (result.done) finish();
        return result;
      } catch (error) {
        finish();
        throw wire(error);
      }
    },
    async return(value?: unknown) {
      handle.abort();
      try {
        return (await inner.return?.(value)) ?? { done: true, value };
      } finally {
        finish();
      }
    },
    async throw(error?: unknown) {
      handle.abort();
      try {
        if (inner.throw) return await inner.throw(error);
        throw error;
      } finally {
        finish();
      }
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}
