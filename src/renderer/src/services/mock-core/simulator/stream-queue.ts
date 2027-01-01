import type { Timers } from '../../transport/types';

/** L01 §5.7: a stream with nothing to send says so every 15 s. */
export const HEARTBEAT_MS = 15_000;

/**
 * The pull side of a mock stream: items pushed by a listener wait here until the generator takes
 * them. `next` resolves with the items gathered within `windowMs` of the first one (the stream's
 * coalescing window), with `[]` on a heartbeat, or with `undefined` once aborted.
 */
export class StreamQueue<T> {
  private items: T[] = [];
  private wake: (() => void) | undefined;

  constructor(
    private readonly timers: Timers,
    private readonly signal?: AbortSignal,
  ) {}

  push(item: T): void {
    this.items.push(item);
    this.wake?.();
  }

  /** Items already waiting, without blocking. */
  drain(): T[] {
    const items = this.items;
    this.items = [];
    return items;
  }

  next(windowMs: number): Promise<T[] | undefined> {
    if (this.signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const handles: unknown[] = [];
      let settled = false;
      const finish = (value: T[] | undefined) => {
        if (settled) return;
        settled = true;
        for (const handle of handles) this.timers.clearTimeout(handle);
        this.signal?.removeEventListener('abort', onAbort);
        this.wake = undefined;
        resolve(value);
      };
      const onAbort = () => finish(undefined);
      const collect = () => {
        if (windowMs <= 0) finish(this.drain());
        else handles.push(this.timers.setTimeout(() => finish(this.drain()), windowMs));
      };
      this.signal?.addEventListener('abort', onAbort, { once: true });
      handles.push(this.timers.setTimeout(() => finish([]), HEARTBEAT_MS));
      if (this.items.length > 0) collect();
      else
        this.wake = () => {
          this.wake = undefined;
          collect();
        };
    });
  }
}
