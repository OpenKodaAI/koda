import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionStreamItem } from '@/services';
import { createChatBatcher, HIDDEN_FLUSH_MS } from './chat-stream';

const item = (seq: number) => ({ kind: 'delta', seq }) as unknown as SessionStreamItem;

let hidden = false;
beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  // jsdom has requestAnimationFrame on a 16 ms timer; a hidden page never fires it.
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) =>
    hidden ? 0 : window.setTimeout(callback, 16),
  );
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const hide = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
};

const out = (stepId: string, offset: number, text: string) =>
  ({ kind: 'tool.output', stepId, offset, text }) as unknown as SessionStreamItem;
const finished = (stepId: string) =>
  ({ kind: 'event', type: 'tool.finished', payload: { stepId } }) as unknown as SessionStreamItem;

describe('tool output previews (L06 §5.15: at most 4 updates a second per step)', () => {
  const applied = (apply: ReturnType<typeof vi.fn>) =>
    apply.mock.calls.flatMap((call) =>
      (call[1] as SessionStreamItem[]).filter((one) => one.kind === 'tool.output'),
    ) as unknown as { stepId: string; offset: number; text: string }[];

  it('merges a burst into at most 4 items a second per step, losing no text', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    let offset = 0;
    for (let i = 0; i < 100; i += 1) {
      batcher.feed('c', [out('stp_1', offset, 'ab')]);
      offset += 2;
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(300);
    const items = applied(apply);
    expect(items.length).toBeLessThanOrEqual(5);
    expect(items.map((one) => one.text).join('')).toBe('ab'.repeat(100));
    // Each item continues where the one before ended.
    let next = 0;
    for (const one of items) {
      expect(one.offset).toBe(next);
      next += one.text.length;
    }
  });

  it('paces each step on its own', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    batcher.feed('c', [out('stp_1', 0, 'a'), out('stp_2', 0, 'b')]);
    await vi.advanceTimersByTimeAsync(20);
    expect(applied(apply).map((one) => one.stepId)).toEqual(['stp_1', 'stp_2']);
  });

  it('drops the output still waiting when its tool finishes', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    batcher.feed('c', [out('stp_1', 0, 'first')]);
    await vi.advanceTimersByTimeAsync(20);
    batcher.feed('c', [out('stp_1', 5, 'second')]);
    batcher.feed('c', [finished('stp_1')]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(applied(apply).map((one) => one.text)).toEqual(['first']);
  });
});

describe('chat stream batcher (L27 B6, B7)', () => {
  it('applies a burst once per frame, in arrival order', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    batcher.feed('c', [item(1), item(2)]);
    batcher.feed('c', [item(3)]);
    expect(apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[1]).toEqual([item(1), item(2), item(3)]);
  });

  it('flushes on a timer while the page is hidden, where an animation frame never fires (adv-m3 #13)', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    hidden = true;
    batcher.feed('c', [item(1)]);
    await vi.advanceTimersByTimeAsync(HIDDEN_FLUSH_MS + 10);
    expect(apply).toHaveBeenCalledTimes(1);
    batcher.feed('c', [item(2)]);
    await vi.advanceTimersByTimeAsync(HIDDEN_FLUSH_MS + 10);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('flushes at once when the page is hidden with items waiting for a frame, and when shown', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    batcher.feed('c', [item(1)]);
    hide(true);
    expect(apply).toHaveBeenCalledTimes(1);
    batcher.feed('c', [item(2)]);
    hide(false);
    expect(apply).toHaveBeenCalledTimes(2);
    // Nothing is applied twice.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('keeps a long hidden burst in order and applies it whole', () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    hidden = true;
    for (let i = 0; i < 5_000; i += 1) batcher.feed('c', [item(i)]);
    batcher.flush();
    const applied = apply.mock.calls[0]?.[1] as SessionStreamItem[];
    expect(applied).toHaveLength(5_000);
    expect(applied.map((one) => (one as unknown as { seq: number }).seq).slice(0, 3)).toEqual([
      0, 1, 2,
    ]);
  });

  it('forgets what is queued for a conversation that is reloading', async () => {
    const apply = vi.fn();
    const batcher = createChatBatcher(apply);
    batcher.feed('c', [item(1)]);
    batcher.drop('c');
    await vi.advanceTimersByTimeAsync(50);
    expect(apply).not.toHaveBeenCalled();
  });
});
