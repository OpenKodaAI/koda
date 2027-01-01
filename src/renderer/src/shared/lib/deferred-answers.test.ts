import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXPIRY_MARGIN_MS,
  UNDO_WINDOW_MS,
  answerEntry,
  dropHeldAnswer,
  flushHeldAnswers,
  forgetSentAnswer,
  holdAnswer,
  isUnloading,
  resetAnswers,
  setAnswerDropSink,
  undoHeldAnswer,
  undoWindow,
} from './deferred-answers';

const NOW = Date.parse('2026-12-12T10:00:00.000Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  resetAnswers();
  setAnswerDropSink(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('holdAnswer: the undo window (L06 §5.11.1)', () => {
  it('sends when the window closes and keeps the choice as sent', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'allow-once' }, send);
    expect(answerEntry('apr_1')?.phase).toBe('held');
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(answerEntry('apr_1')).toMatchObject({
      phase: 'sent',
      value: { optionId: 'allow-once' },
    });
  });

  it('Undo inside the window cancels the send and leaves the request as it was', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'deny' }, send);
    expect(undoHeldAnswer('apr_1')).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(send).not.toHaveBeenCalled();
    expect(answerEntry('apr_1')).toBeUndefined();
  });

  it('Undo after the send is refused: an answer in the Core is final', async () => {
    holdAnswer('apr_1', { optionId: 'deny' }, vi.fn().mockResolvedValue(true));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(undoHeldAnswer('apr_1')).toBe(false);
    expect(answerEntry('apr_1')?.phase).toBe('sent');
  });

  it('puts the request back when the Core refuses the answer', async () => {
    holdAnswer('apr_1', { optionId: 'deny' }, vi.fn().mockResolvedValue(false));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(answerEntry('apr_1')).toBeUndefined();
  });

  it('answering again while held replaces the answer and restarts the window', async () => {
    const first = vi.fn().mockResolvedValue(true);
    const second = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'deny' }, first);
    await vi.advanceTimersByTimeAsync(3_000);
    holdAnswer('apr_1', { optionId: 'allow-once' }, second);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(answerEntry('apr_1')?.value).toEqual({ optionId: 'allow-once' });
  });
});

describe('flushHeldAnswers: an answer is never lost when the person leaves', () => {
  it('sends every held answer at once, each exactly once', async () => {
    const a = vi.fn().mockResolvedValue(true);
    const b = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'a' }, a);
    holdAnswer('dec_1', { optionId: 'b' }, b);
    await flushHeldAnswers();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('flushes on pagehide', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'a' }, send);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('flushes on beforeunload', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'a' }, send);
    window.dispatchEvent(new Event('beforeunload'));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does nothing for an answer that was undone', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'a' }, send);
    undoHeldAnswer('apr_1');
    await flushHeldAnswers();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('the window never outlives the approval (adv-m3 #3)', () => {
  it('is 5 s when the approval has time, or no expiry', () => {
    expect(undoWindow(undefined, NOW)).toBe(UNDO_WINDOW_MS);
    expect(undoWindow(null, NOW)).toBe(UNDO_WINDOW_MS);
    expect(undoWindow(at(60_000), NOW)).toBe(UNDO_WINDOW_MS);
    expect(undoWindow('not a date', NOW)).toBe(UNDO_WINDOW_MS);
  });

  it('is clamped to the time left minus the margin', () => {
    expect(undoWindow(at(4_000), NOW)).toBe(4_000 - EXPIRY_MARGIN_MS);
    expect(undoWindow(at(UNDO_WINDOW_MS + EXPIRY_MARGIN_MS), NOW)).toBe(UNDO_WINDOW_MS);
  });

  it('is zero (send at once) when too little time is left or the time has passed', () => {
    expect(undoWindow(at(EXPIRY_MARGIN_MS + 500), NOW)).toBe(0);
    expect(undoWindow(at(-1_000), NOW)).toBe(0);
  });

  it('commits at the clamped time, before the approval expires', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'allow-once' }, send, { expiresAt: at(4_500) });
    await vi.advanceTimersByTimeAsync(2_499);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(Date.now() - NOW).toBeLessThan(4_500);
  });

  it('sends at once, with no Undo, when the approval is about to expire', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'allow-once' }, send, { expiresAt: at(2_500) });
    expect(send).toHaveBeenCalledTimes(1);
    expect(answerEntry('apr_1')?.phase).toBe('sending');
    expect(undoHeldAnswer('apr_1')).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(answerEntry('apr_1')?.phase).toBe('sent');
  });

  it('a replaced answer is clamped from the moment it is replaced', async () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(true), {
      expiresAt: at(7_000),
    });
    await vi.advanceTimersByTimeAsync(4_500);
    holdAnswer('apr_1', { optionId: 'b' }, send, { expiresAt: at(7_000) });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('a send that does not go through tells the person (adv-m3 round 2 N10)', () => {
  it('shows the drop notice when the Core refuses the sent answer', async () => {
    const sink = vi.fn();
    setAnswerDropSink(sink);
    holdAnswer('apr_1', { optionId: 'deny' }, vi.fn().mockResolvedValue(false));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(sink).toHaveBeenCalledWith('apr_1');
    expect(answerEntry('apr_1')).toBeUndefined();
  });

  it('shows it when the send throws, and the request is back as it was', async () => {
    const sink = vi.fn();
    setAnswerDropSink(sink);
    holdAnswer('frm_1', { values: {} }, vi.fn().mockRejectedValue(new Error('link down')));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(answerEntry('frm_1')).toBeUndefined();
  });

  it('shows it for a refused answer sent on unload too', async () => {
    const sink = vi.fn();
    setAnswerDropSink(sink);
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(false));
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it('does not tell anything for an accepted answer', async () => {
    const sink = vi.fn();
    setAnswerDropSink(sink);
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(sink).not.toHaveBeenCalled();
  });

  it('a second answer on a key that is sending is not overwritten by the first result', async () => {
    let finish: (accepted: boolean) => void = () => undefined;
    const first = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    holdAnswer('apr_1', { optionId: 'deny' }, first);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(answerEntry('apr_1')?.phase).toBe('sending');
    const second = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'allow-once' }, second);
    finish(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(answerEntry('apr_1')).toMatchObject({
      phase: 'held',
      value: { optionId: 'allow-once' },
    });
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(second).toHaveBeenCalledTimes(1);
    expect(answerEntry('apr_1')?.phase).toBe('sent');
  });
});

describe('the window unloading (adv-m3 round 2 N10)', () => {
  it('posts the held answer within the same task: no await between the event and the send', () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'a' }, send);
    holdAnswer('frm_1', { values: {} }, send);
    window.dispatchEvent(new Event('pagehide'));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does the same on beforeunload', () => {
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('dec_1', { optionId: 'a' }, send);
    window.dispatchEvent(new Event('beforeunload'));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('tells the sender it is leaving, only while it sends', () => {
    const seen: boolean[] = [];
    holdAnswer('apr_1', { optionId: 'a' }, () => {
      seen.push(isUnloading());
      return Promise.resolve(true);
    });
    window.dispatchEvent(new Event('pagehide'));
    expect(seen).toEqual([true]);
    expect(isUnloading()).toBe(false);
  });

  it('a flush by navigation is not an unload', async () => {
    const seen: boolean[] = [];
    holdAnswer('apr_1', { optionId: 'a' }, () => {
      seen.push(isUnloading());
      return Promise.resolve(true);
    });
    await flushHeldAnswers();
    expect(seen).toEqual([false]);
  });
});

describe('a held answer dropped because the request closed elsewhere', () => {
  it('tells the person once, and never sends it', async () => {
    const sink = vi.fn();
    setAnswerDropSink(sink);
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_1', { optionId: 'allow-once' }, send);
    expect(dropHeldAnswer('apr_1')).toBe(true);
    expect(sink).toHaveBeenCalledExactlyOnceWith('apr_1');
    expect(dropHeldAnswer('apr_1')).toBe(false);
    expect(sink).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(send).not.toHaveBeenCalled();
    expect(answerEntry('apr_1')).toBeUndefined();
  });

  it('does not tell anything for Undo, nor for an answer already sent', async () => {
    const sink = vi.fn();
    setAnswerDropSink(sink);
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    undoHeldAnswer('apr_1');
    holdAnswer('apr_2', { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(dropHeldAnswer('apr_2')).toBe(false);
    expect(sink).not.toHaveBeenCalled();
  });
});

describe('what stays in memory', () => {
  it('forgets a sent answer once its request is resolved', async () => {
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(forgetSentAnswer('apr_1')).toBe(true);
    expect(answerEntry('apr_1')).toBeUndefined();
  });

  it('never forgets an answer still inside its window', () => {
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    expect(forgetSentAnswer('apr_1')).toBe(false);
    expect(answerEntry('apr_1')?.phase).toBe('held');
  });

  it('keeps the sent answers bounded', async () => {
    for (let i = 0; i < 150; i++) {
      holdAnswer(`apr_${i}`, { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    }
    await flushHeldAnswers();
    expect(answerEntry('apr_0')).toBeUndefined();
    expect(answerEntry('apr_149')?.phase).toBe('sent');
  });

  it('writes nothing to storage: a held answer is memory only', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    holdAnswer('apr_1', { optionId: 'a' }, vi.fn().mockResolvedValue(true));
    await flushHeldAnswers();
    expect(set).not.toHaveBeenCalled();
  });
});
