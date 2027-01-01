import type { SessionStreamItem } from '@/services';
import { isHidden } from '@/shared/live';

/** While the page is hidden an animation frame never fires: a timer applies what arrives. */
export const HIDDEN_FLUSH_MS = 250;

type Handle = { raf: number } | { timer: ReturnType<typeof setTimeout> };

/** One animation frame; a timer where there is none (tests) or the page is hidden. */
function schedule(callback: () => void): Handle {
  if (!isHidden() && typeof requestAnimationFrame === 'function')
    return { raf: requestAnimationFrame(callback) };
  return { timer: setTimeout(callback, isHidden() ? HIDDEN_FLUSH_MS : 16) };
}

function cancel(handle: Handle): void {
  if ('raf' in handle) cancelAnimationFrame(handle.raf);
  else clearTimeout(handle.timer);
}

/** A tool's output preview changes at most this often per step (4 a second, L06 §5.15). */
export const OUTPUT_EVERY_MS = 250;

type OutputItem = Extract<SessionStreamItem, { kind: 'tool.output' }>;

/** One step's output lane: when it last went out, and what waits for the next slot. */
interface OutputLane {
  lastAt: number;
  pending?: OutputItem;
  timer?: ReturnType<typeof setTimeout>;
}

const ENDED = new Set(['tool.finished', 'tool.failed', 'tool.denied', 'tool.cancelled']);

/** The step a tool-ending event closes, if the item is one. */
function endedStep(item: SessionStreamItem): string | undefined {
  if (item.kind !== 'event' || !ENDED.has(item.type)) return undefined;
  const step = (item.payload as Record<string, unknown>)['stepId'];
  return typeof step === 'string' ? step : undefined;
}

export interface ChatBatcher {
  /** Queues stream items of a conversation; they are applied together at the next frame. */
  feed: (conversationId: string, items: readonly SessionStreamItem[]) => void;
  /** Applies what is queued now (a conversation, or all of them). */
  flush: (conversationId?: string) => void;
  /** Forgets what is queued for a conversation (it is being reloaded). */
  drop: (conversationId: string) => void;
}

/**
 * Streaming text arrives faster than the screen paints: items are collected and applied once per
 * animation frame (L27 B6, B7), in arrival order, so a burst of deltas is one store update and
 * one render. Events and deltas share the queue, so the transcript never sees them out of order.
 * A hidden page paints no frames, so it flushes on a timer instead and on `visibilitychange`, and
 * the transcript, phase and pending card never go stale behind a minimised window.
 */
export function createChatBatcher(
  apply: (conversationId: string, items: SessionStreamItem[]) => void,
): ChatBatcher {
  const queued = new Map<string, SessionStreamItem[]>();
  let handle: Handle | undefined;

  const run = (conversationId?: string) => {
    const ids = conversationId === undefined ? [...queued.keys()] : [conversationId];
    for (const id of ids) {
      const items = queued.get(id);
      queued.delete(id);
      if (items?.length) apply(id, items);
    }
    if (queued.size === 0 && handle !== undefined) {
      cancel(handle);
      handle = undefined;
    }
  };

  // The page hides or shows: what waits for a frame that will not come is applied now.
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => run());

  const enqueue = (conversationId: string, items: readonly SessionStreamItem[]) => {
    if (items.length === 0) return;
    // Appended into the queue it has: a long run in a hidden window is not copied per feed.
    const waiting = queued.get(conversationId);
    if (waiting) for (const one of items) waiting.push(one);
    else queued.set(conversationId, [...items]);
    handle ??= schedule(() => {
      handle = undefined;
      run();
    });
  };

  // Tool output previews: one item per step per slot, a burst merged into it (offsets are
  // contiguous, so the merge loses nothing). The Core's stored result replaces the preview when
  // the tool ends, so what still waits then is dropped.
  const lanes = new Map<string, OutputLane>();
  const laneKey = (conversationId: string, stepId: string) => `${conversationId}\u0000${stepId}`;

  const release = (conversationId: string, lane: OutputLane) => {
    clearTimeout(lane.timer);
    lane.timer = undefined;
    const pending = lane.pending;
    lane.pending = undefined;
    if (!pending) return;
    lane.lastAt = Date.now();
    enqueue(conversationId, [pending]);
  };

  const paceOutput = (conversationId: string, item: OutputItem) => {
    const key = laneKey(conversationId, item.stepId);
    const lane = lanes.get(key) ?? { lastAt: Number.NEGATIVE_INFINITY };
    lanes.set(key, lane);
    const pending = lane.pending;
    if (pending && pending.offset + pending.text.length === item.offset) {
      lane.pending = { ...pending, text: pending.text + item.text };
    } else {
      if (pending) release(conversationId, lane);
      lane.pending = item;
    }
    const wait = lane.lastAt + OUTPUT_EVERY_MS - Date.now();
    if (wait <= 0) release(conversationId, lane);
    else lane.timer ??= setTimeout(() => release(conversationId, lane), wait);
  };

  return {
    feed: (conversationId, items) => {
      const rest: SessionStreamItem[] = [];
      for (const item of items) {
        if (item.kind === 'tool.output') {
          paceOutput(conversationId, item);
          continue;
        }
        const ended = endedStep(item);
        if (ended !== undefined) {
          const key = laneKey(conversationId, ended);
          clearTimeout(lanes.get(key)?.timer);
          lanes.delete(key);
        }
        rest.push(item);
      }
      enqueue(conversationId, rest);
    },
    flush: run,
    drop: (conversationId) => {
      queued.delete(conversationId);
      for (const [key, lane] of lanes) {
        if (!key.startsWith(`${conversationId}\u0000`)) continue;
        clearTimeout(lane.timer);
        lanes.delete(key);
      }
    },
  };
}
