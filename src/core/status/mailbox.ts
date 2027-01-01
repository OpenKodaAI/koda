import type { StatusSnapshotEntity, StatusWatchItem } from '@koda/contracts/entities/status';
import { Waker, type Clock } from '../kernel';

/** Latest value wins for a slow reader: what waits is one item, never a queue (L22 §5.7). */
export function createMailbox(clock: Clock) {
  const waker = new Waker<'item'>(clock);
  let waiting: { seq: number; full?: StatusSnapshotEntity; patch: Partial<StatusSnapshotEntity> } =
    {
      seq: 0,
      patch: {},
    };
  let ready = false;
  return {
    push(item: StatusWatchItem) {
      ready = true;
      waiting.seq = item.seq;
      if ('full' in item) waiting = { seq: item.seq, full: item.full, patch: {} };
      else if (waiting.full) waiting.full = Object.assign({}, waiting.full, item.patch);
      else waiting.patch = Object.assign({}, waiting.patch, item.patch);
      waker.notify('item');
    },
    async *items(signal: AbortSignal): AsyncGenerator<StatusWatchItem> {
      while (!signal.aborted) {
        if (!ready) {
          if ((await waker.wait(null, signal)) === 'abort') return;
          continue;
        }
        const { seq, full, patch } = waiting;
        waiting = { seq, patch: {} };
        ready = false;
        yield full ? { seq, full } : { seq, patch };
      }
    },
  };
}
