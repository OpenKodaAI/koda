import type { Id } from '@koda/contracts/ids';
import type { SessionDeltaItem, SessionStreamItem } from '@koda/contracts/entities/session-events';
import type { Clock } from '../../kernel';

/**
 * The in-memory side of streaming (L06 §5.1, §5.2, §5.15): the open block text of every streaming
 * message, and the live items (`event`, `delta`, `session.switched`) per conversation. Deltas are
 * coalesced per conversation into one frame per 16 ms (L01 §5.7, L27): adjacent deltas of the same
 * block and channel merge. Pending deltas are flushed before any other item, so a subscriber never
 * sees an event overtake the text that preceded it. Nothing here is persisted.
 */

export const COALESCE_MS = 16;
export const MAX_ITEMS_PER_FRAME = 500;

/** Items the hub carries live (`live.snapshot`, `lagged`, `heartbeat`, `resync` are per stream). */
export type LiveItem = Extract<
  SessionStreamItem,
  { kind: 'event' | 'delta' | 'tool.output' | 'session.switched' | 'session.pending' }
>;

export interface OpenBlock {
  messageId: Id<'msg'>;
  sessionId: string;
  conversationId: string;
  runId: string | null;
  agentId: string;
  blockIndex: number;
  /** Text of the open block so far (`text` channel only). */
  text: string;
}

type Listener = (items: readonly LiveItem[]) => void;

export interface LiveHub {
  needsDelivery(conversationId: string): boolean;
  subscribe(conversationId: string, listener: Listener): () => void;
  publish(conversationId: string, item: LiveItem): void;
  delta(conversationId: string, delta: SessionDeltaItem): void;
  /** Flushes pending deltas of every conversation now (tests, shutdown). */
  flush(): void;
  open(block: OpenBlock): void;
  block(messageId: string): OpenBlock | undefined;
  close(messageId: string): void;
  streamingIn(sessionId: string): OpenBlock[];
  streamingRuns(): ReadonlySet<string>;
}

function merge(pending: SessionDeltaItem[], next: SessionDeltaItem): void {
  const last = pending.at(-1);
  if (
    last &&
    last.messageId === next.messageId &&
    last.blockIndex === next.blockIndex &&
    last.channel === next.channel &&
    last.offset + last.text.length === next.offset &&
    last.text.length + next.text.length <= 65_536
  ) {
    pending[pending.length - 1] = { ...last, text: last.text + next.text, afterSeq: next.afterSeq };
    return;
  }
  pending.push(next);
}

export function createLiveHub(clock: Clock): LiveHub {
  const listeners = new Map<string, Set<Listener>>();
  const pending = new Map<string, SessionDeltaItem[]>();
  const timers = new Map<string, () => void>();
  const blocks = new Map<string, OpenBlock>();

  const deliver = (conversationId: string, items: readonly LiveItem[]): void => {
    if (items.length === 0) return;
    for (const listener of [...(listeners.get(conversationId) ?? [])]) {
      for (let i = 0; i < items.length; i += MAX_ITEMS_PER_FRAME) {
        listener(items.slice(i, i + MAX_ITEMS_PER_FRAME));
      }
    }
  };

  const flushOne = (conversationId: string): void => {
    timers.get(conversationId)?.();
    timers.delete(conversationId);
    const items = pending.get(conversationId) ?? [];
    pending.delete(conversationId);
    deliver(conversationId, items);
  };

  return {
    needsDelivery: (id) => listeners.has(id) || pending.has(id),
    subscribe(conversationId, listener) {
      const set = listeners.get(conversationId) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(conversationId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(conversationId);
      };
    },
    publish(conversationId, item) {
      flushOne(conversationId);
      deliver(conversationId, [item]);
    },
    delta(conversationId, delta) {
      const list = pending.get(conversationId) ?? [];
      merge(list, delta);
      pending.set(conversationId, list);
      if (!timers.has(conversationId)) {
        timers.set(
          conversationId,
          clock.setTimer(COALESCE_MS, () => {
            timers.delete(conversationId);
            flushOne(conversationId);
          }),
        );
      }
    },
    flush() {
      for (const conversationId of [...pending.keys()]) flushOne(conversationId);
    },
    open(block) {
      blocks.set(block.messageId, block);
    },
    block: (messageId) => blocks.get(messageId),
    close(messageId) {
      blocks.delete(messageId);
    },
    streamingIn: (sessionId) => [...blocks.values()].filter((b) => b.sessionId === sessionId),
    streamingRuns() {
      const runs = new Set<string>();
      for (const block of blocks.values()) {
        if (block.runId && block.text.length > 0) runs.add(block.runId);
      }
      return runs;
    },
  };
}
