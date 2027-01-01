import { AsyncIteratorClass } from '@orpc/contract';
import { STREAM_LIMITS } from '@koda/contracts/rpc/common';
import { toIso, type Clock } from './clock';

/**
 * The items of a job for those who watch it: the ones that are there, then each new one, and the end
 * when the job is over. Who comes back names the place where it was.
 */
export function eventBuffer<T>(clock: Clock, limit: number = STREAM_LIMITS.bufferItems, start = 0) {
  const items: T[] = [];
  let head = start;
  const waiting = new Set<() => void>();
  let closed = false;
  function wake() {
    for (const fn of waiting) fn();
  }
  const buffer = {
    push(item: T) {
      if (closed) return;
      items.push(item);
      head++;
      if (items.length > limit) items.shift();
      wake();
    },
    close() {
      closed = true;
      wake();
    },
    async *read(cursor = 0, signal?: AbortSignal) {
      while (!signal?.aborted) {
        const base = head - items.length;
        if (cursor > head || cursor < base) {
          cursor = base;
          yield { type: 'resync' as const, head: base };
          continue;
        }
        if (cursor < head) {
          const batch = items.slice(cursor - base, cursor - base + STREAM_LIMITS.maxItemsPerFrame);
          cursor += batch.length;
          yield { type: 'items' as const, items: batch, cursor };
          continue;
        }
        if (closed) {
          yield { type: 'end' as const, reason: 'completed' as const };
          return;
        }
        const heartbeat = await new Promise<boolean>((resolve) => {
          const done = () => {
            cancel();
            waiting.delete(done);
            signal?.removeEventListener('abort', done);
            resolve(false);
          };
          const cancel = clock.setTimer(STREAM_LIMITS.heartbeatMs, () => {
            resolve(true);
            done();
          });
          signal?.addEventListener('abort', done, { once: true });
          waiting.add(done);
        });
        if (heartbeat) yield { type: 'heartbeat' as const, at: toIso(clock.now()) };
      }
    },
  };

  return {
    push: buffer.push,
    close: buffer.close,
    read(cursor = 0, signal?: AbortSignal) {
      const cancel = new AbortController();
      const reader = buffer.read(
        cursor,
        signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal,
      );
      return new AsyncIteratorClass(
        () => reader.next(),
        async () => {
          cancel.abort();
          await reader.return();
        },
      );
    },
  };
}
