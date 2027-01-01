import type { ClientLink, ClientOptions } from '@orpc/client';
import { KodaError } from '@koda/contracts/errors';
import { rendererMeta, isProcedurePath } from '../procedures';
import { realTimers, type Timers } from './types';

type Context = Record<never, never>;
type Link = ClientLink<Context>;

interface Slot {
  link: Link;
  /** Rejects with `core.unavailable` when this link closes. */
  closed: Promise<never>;
  close(): void;
}

/** Client-side deadlines (L30 §5.1 rule 3, L01 `timeoutMs`); a stream's covers its first reply. */
export const CALL_TIMEOUT_MS = { query: 30_000, command: 60_000, stream: 30_000 } as const;

const unavailable = (detail: string) => new KodaError('core.unavailable', { detail });

function isAsyncIterator(value: unknown): value is AsyncIterator<unknown> & {
  return?: (value?: unknown) => Promise<IteratorResult<unknown>>;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { next?: unknown }).next === 'function' &&
    Symbol.asyncIterator in value
  );
}

/**
 * The link behind every real transport (`ipc`, `ws`). A call made while no link is open waits for
 * the next one (the `DynamicLink` behaviour, spike S2). When the open link closes, every call and
 * stream read still pending on it rejects with `core.unavailable` at once: a call on a dead
 * `MessagePort` would otherwise never settle (L30 §4.1, §10 #5). A call that has not settled
 * within its deadline after it was sent also rejects `core.unavailable`.
 */
export class GuardedLink implements Link {
  private slot: Slot | undefined;
  private waiting: ((slot: Slot) => void)[] = [];

  constructor(private readonly timers: Timers = realTimers) {}

  isOpen(): boolean {
    return this.slot !== undefined;
  }

  /** Makes `link` the open link; waiting calls go out on it. */
  attach(link: Link): void {
    this.detach('replaced');
    let close = () => {};
    const closed = new Promise<never>((_, reject) => {
      close = () => reject(unavailable('link closed'));
    });
    closed.catch(() => {});
    const slot: Slot = { link, closed, close };
    this.slot = slot;
    const waiting = this.waiting;
    this.waiting = [];
    for (const resolve of waiting) resolve(slot);
  }

  /** The open link closed: everything pending on it rejects `core.unavailable`. */
  detach(_reason = 'closed'): void {
    const slot = this.slot;
    this.slot = undefined;
    slot?.close();
  }

  async call(
    path: readonly string[],
    input: unknown,
    options: ClientOptions<Context>,
  ): Promise<unknown> {
    const slot = this.slot ?? (await this.nextSlot(options.signal));
    const full = path.join('.');
    const kind = isProcedurePath(full) ? rendererMeta(full).kind : 'query';
    const controller = new AbortController();
    const outer = options.signal;
    const onAbort = () => controller.abort(outer?.reason);
    outer?.addEventListener('abort', onAbort, { once: true });
    let timer: unknown;
    const deadline = new Promise<never>((_, reject) => {
      timer = this.timers.setTimeout(
        () => reject(unavailable(`${full} timed out`)),
        CALL_TIMEOUT_MS[kind],
      );
    });
    try {
      const result = await Promise.race([
        slot.link.call(path, input, { ...options, signal: controller.signal }),
        slot.closed,
        deadline,
      ]);
      return isAsyncIterator(result) ? guardIterator(result, slot) : result;
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      this.timers.clearTimeout(timer);
      outer?.removeEventListener('abort', onAbort);
    }
  }

  private nextSlot(signal: AbortSignal | undefined): Promise<Slot> {
    return new Promise<Slot>((resolve, reject) => {
      const take = (slot: Slot) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(slot);
      };
      const onAbort = () => {
        this.waiting = this.waiting.filter((entry) => entry !== take);
        reject(new KodaError('rpc.cancelled'));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(take);
    });
  }
}

/** Stream reads race the link's close, so a stream on a dead port ends with `core.unavailable`. */
function guardIterator(
  inner: AsyncIterator<unknown> & {
    return?: (value?: unknown) => Promise<IteratorResult<unknown>>;
  },
  slot: Slot,
): AsyncIteratorObject<unknown, unknown, unknown> {
  const guarded = {
    next: () => Promise.race([inner.next(), slot.closed]),
    return: async (value?: unknown) => {
      await inner.return?.(value).catch(() => undefined);
      return { done: true, value };
    },
    [Symbol.asyncIterator]() {
      return guarded;
    },
  } as AsyncIteratorObject<unknown, unknown, unknown>;
  return guarded;
}
