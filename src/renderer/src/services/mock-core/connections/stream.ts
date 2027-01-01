import type { MockContext } from '../handlers/types';
import { StreamQueue } from '../simulator/stream-queue';
import { MOCK_FEED_LIMITS } from '../feed';

type Frame<T> =
  | { type: 'items'; items: T[]; cursor: number }
  | { type: 'heartbeat'; at: string }
  | { type: 'end'; reason: 'completed' | 'entity-deleted' }
  | { type: 'resync'; head: number };

export class Journal<T> {
  readonly entries: T[] = [];
  private floor = 0;
  private readonly watchers = new Set<() => void>();
  end?: 'completed' | 'entity-deleted';
  private clearDeadline?: () => void;
  deadline(ctx: MockContext, ms: number, item: T) {
    const { timers } = ctx.kernel;
    const until = ctx.kernel.now() + ms;
    const timer = timers.setTimeout(() => {
      if (ctx.kernel.now() < until || this.end) return;
      this.append(item);
      this.finish();
    }, ms);
    this.clearDeadline = () => timers.clearTimeout(timer);
  }
  append(...items: T[]) {
    if (this.end) return;
    this.entries.push(...items);
    if (this.entries.length > MOCK_FEED_LIMITS.bufferItems)
      this.floor += this.entries.splice(
        0,
        this.entries.length - MOCK_FEED_LIMITS.bufferItems,
      ).length;
    this.wake();
  }
  finish(reason: 'completed' | 'entity-deleted' = 'completed') {
    this.clearDeadline?.();
    delete this.clearDeadline;
    this.end = reason;
    this.wake();
  }
  private wake() {
    for (const listener of this.watchers) listener();
  }
  get head() {
    return this.floor + this.entries.length;
  }
  async *read(
    ctx: MockContext,
    streamId?: string,
    after = 0,
  ): AsyncGenerator<Frame<T>, void, undefined> {
    const subscription = ctx.feed.openJournal(ctx.clientId, streamId, ctx.signal);
    const queue = new StreamQueue<true>(ctx.kernel.timers, subscription.signal);
    const notify = () => queue.push(true);
    this.watchers.add(notify);
    try {
      while (!subscription.signal.aborted) {
        if (after < this.floor || after > this.head) {
          after = this.floor;
          yield { type: 'resync', head: after };
          continue;
        }
        if (after < this.head) {
          const start = after - this.floor;
          const items = this.entries.slice(start, start + MOCK_FEED_LIMITS.maxItemsPerFrame);
          after += items.length;
          yield { type: 'items', items, cursor: after };
          continue;
        }
        if (this.end) {
          yield { type: 'end', reason: this.end };
          return;
        }
        const changes = await queue.next(0);
        if (changes?.length === 0) yield { type: 'heartbeat', at: ctx.kernel.iso() };
      }
    } finally {
      this.watchers.delete(notify);
      subscription.close();
    }
  }
}
