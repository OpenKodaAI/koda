import { parseTopic, topicMatches, type ParsedTopic } from '@koda/contracts/topics';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import { fail, type MockChange, type MockKernel } from './kernel';
import { SessionCredit } from './simulator/session-credit';

/** L01 §5.7/§5.8 numbers the mock feed honours (mirrors `STREAM_LIMITS`, which pulls Zod). */
export const MOCK_FEED_LIMITS = {
  maxItemsPerFrame: 500,
  bufferItems: 2_000,
  bufferBytes: 1_048_576,
  maxStreamsPerClient: 256,
  heartbeatMs: 15_000,
  coalesceMs: 50,
} as const;

export type MockFeedFrame =
  | { type: 'items'; items: MockChange[]; cursor: number }
  | { type: 'resync'; head: number }
  | { type: 'heartbeat'; at: string }
  | { type: 'end'; reason: 'completed' | 'shutdown' };

interface Subscription {
  owner?: string;
  acked: number;
  /** `seq` of every item sent and not yet acknowledged. */
  unacked: number[];
  cancelled: boolean;
  wake?: () => void;
}

/** Only the last change per `(topic, entityId)` (L01 §5.8 credit rule, step 1). */
function coalesce(items: MockChange[]): MockChange[] {
  const last = new Map<string, MockChange>();
  for (const item of items) {
    const key = `${item.topic}\u0000${item.entityId ?? ''}`;
    last.delete(key);
    last.set(key, item);
  }
  return [...last.values()];
}

/**
 * `feed.changes`, `streams.ack` and `streams.cancel` of the mock Core: frames of at most 500
 * items, changes coalesced for 50 ms, a heartbeat every 15 s, and the credit rule (more than
 * 2 000 unacknowledged items: coalesce, then `resync`).
 */
export class MockFeed {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly sessions = new Map<string, { credit: SessionCredit; close(): void }>();
  private anonymous = 0;

  constructor(private readonly kernel: MockKernel) {}

  get activeStreams(): number {
    return this.subscriptions.size + this.sessions.size;
  }

  ack(streamId: string, cursor: unknown, clientId?: string): void {
    const session = this.sessions.get(streamId);
    if (session) return session.credit.ack(cursor);
    const sub = this.subscriptions.get(streamId);
    if (!sub || (sub.owner && sub.owner !== clientId)) fail('rpc.not_found', 'stream');
    if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0)
      fail('rpc.invalid_input', 'cursor');
    sub.acked = Math.max(sub.acked, cursor);
    sub.unacked = sub.unacked.filter((seq) => seq > sub.acked);
    sub.wake?.();
  }

  cancel(streamId: string, clientId?: string): void {
    this.sessions.get(streamId)?.close();
    const sub = this.subscriptions.get(streamId);
    if (!sub || (clientId && sub.owner && sub.owner !== clientId)) return;
    this.subscriptions.delete(streamId);
    sub.cancelled = true;
    sub.wake?.();
  }

  private idFor(streamId: unknown): string {
    if (this.activeStreams >= MOCK_FEED_LIMITS.maxStreamsPerClient) fail('rpc.rate_limited');
    const id = typeof streamId === 'string' ? streamId : 'anonymous:' + ++this.anonymous;
    if (this.sessions.has(id) || this.subscriptions.has(id)) fail('rpc.invalid_input', 'streamId');
    return id;
  }

  openJournal(owner: string, streamId: unknown, signal?: AbortSignal) {
    const id = this.idFor(streamId);
    const controller = new AbortController();
    const close = () => {
      signal?.removeEventListener('abort', close);
      if (this.subscriptions.get(id) === sub) this.subscriptions.delete(id);
      controller.abort();
    };
    const sub: Subscription = { owner, acked: 0, unacked: [], cancelled: false };
    sub.wake = () => {
      if (sub.cancelled) close();
    };
    this.subscriptions.set(id, sub);
    signal?.addEventListener('abort', close, { once: true });
    if (signal?.aborted) close();
    return { signal: controller.signal, close };
  }
  dispose() {
    for (const id of [...this.subscriptions.keys(), ...this.sessions.keys()]) this.cancel(id);
  }

  async *session(
    streamId: unknown,
    signal: AbortSignal | undefined,
    open: (signal: AbortSignal) => AsyncIterable<SessionStreamItem>,
  ): AsyncGenerator<SessionStreamItem, void, undefined> {
    if (signal?.aborted) return;
    const id = this.idFor(streamId);
    const controller = new AbortController();
    const credit = new SessionCredit(MOCK_FEED_LIMITS);
    const close = () => {
      if (controller.signal.aborted) return;
      this.sessions.delete(id);
      controller.abort();
    };
    this.sessions.set(id, { credit, close });
    signal?.addEventListener('abort', close, { once: true });
    try {
      for await (const frame of open(controller.signal)) {
        if (controller.signal.aborted) return;
        const resumeAfter = credit.record(frame);
        if (resumeAfter) {
          yield { kind: 'lagged', resumeAfter };
          return;
        }
        yield frame;
      }
    } finally {
      signal?.removeEventListener('abort', close);
      close();
    }
  }

  async *changes(
    input: { after: number; topics?: readonly string[]; streamId?: string },
    signal?: AbortSignal,
  ): AsyncGenerator<MockFeedFrame, void, undefined> {
    const id = this.idFor(input.streamId);
    const sub: Subscription = { acked: input.after, unacked: [], cancelled: false };
    this.subscriptions.set(id, sub);
    const filters = (input.topics ?? [])
      .map(parseTopic)
      .filter((t): t is ParsedTopic => t !== undefined);
    const wanted = (item: MockChange): boolean =>
      filters.length === 0 || filters.some((filter) => topicMatches(filter, item));
    try {
      if (input.after < this.kernel.floor || input.after > this.kernel.head) {
        yield { type: 'resync', head: this.kernel.head };
        return;
      }
      let cursor = input.after;
      for (;;) {
        if (signal?.aborted || sub.cancelled) return;
        const pending = this.kernel.changesAfter(cursor);
        const last = pending[pending.length - 1];
        if (last) {
          let items = pending.filter(wanted);
          let coalesced = false;
          while (items.length > 0) {
            const room = MOCK_FEED_LIMITS.bufferItems - sub.unacked.length;
            if (items.length > room && !coalesced) {
              items = coalesce(items);
              coalesced = true;
              continue;
            }
            const size = Math.min(items.length, room, MOCK_FEED_LIMITS.maxItemsPerFrame);
            if (size <= 0) {
              // Credit exhausted and nothing left to coalesce: the client must refetch.
              yield { type: 'resync', head: this.kernel.head };
              return;
            }
            const chunk = items.slice(0, size);
            items = items.slice(size);
            const chunkLast = chunk[chunk.length - 1];
            if (!chunkLast) break;
            sub.unacked.push(...chunk.map((item) => item.seq));
            yield {
              type: 'items',
              items: chunk.map((item) => ({ ...item })),
              cursor: chunkLast.seq,
            };
          }
          cursor = last.seq;
          continue;
        }
        const woke = await this.wait(sub, signal);
        if (woke === 'stop') return;
        if (woke === 'heartbeat') yield { type: 'heartbeat', at: this.kernel.iso() };
      }
    } finally {
      if (this.subscriptions.get(id) === sub) this.subscriptions.delete(id);
    }
  }

  /** Waits for a change (then 50 ms more, to coalesce), a heartbeat, or the end. */
  private wait(sub: Subscription, signal?: AbortSignal): Promise<'change' | 'heartbeat' | 'stop'> {
    const { timers } = this.kernel;
    return new Promise((resolve) => {
      let settled = false;
      const handles: unknown[] = [];
      const finish = (outcome: 'change' | 'heartbeat' | 'stop'): void => {
        if (settled) return;
        settled = true;
        for (const handle of handles) timers.clearTimeout(handle);
        offChange();
        signal?.removeEventListener('abort', onAbort);
        sub.wake = undefined;
        resolve(outcome);
      };
      const onAbort = (): void => finish('stop');
      const offChange = this.kernel.onChange(() => {
        handles.push(timers.setTimeout(() => finish('change'), MOCK_FEED_LIMITS.coalesceMs));
      });
      sub.wake = () => {
        if (sub.cancelled) finish('stop');
      };
      signal?.addEventListener('abort', onAbort);
      handles.push(timers.setTimeout(() => finish('heartbeat'), MOCK_FEED_LIMITS.heartbeatMs));
    });
  }
}
