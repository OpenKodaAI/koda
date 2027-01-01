import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import {
  dropHeldAnswer,
  flushHeldAnswers,
  isUnloading,
  holdAnswer,
  resetAnswers,
  setAnswerDropSink,
} from '@/shared/lib/deferred-answers';
import { ANSWER_DROPPED_TOAST, connectAnswerNotice } from './answer-notice';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/design-system/primitives', () => ({ toast }));

beforeAll(() => initI18n({}, 'en'));

afterEach(() => {
  delete window.koda;
  toast.mockReset();
  resetAnswers();
  setAnswerDropSink(undefined);
});

describe('the notice of a dropped answer (adv-m3 #3)', () => {
  it('shows one warning toast when a held answer is dropped', () => {
    connectAnswerNotice();
    holdAnswer('apr_1', { optionId: 'allow-once' }, () => Promise.resolve(true));
    dropHeldAnswer('apr_1');
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      id: ANSWER_DROPPED_TOAST,
      title: 'This request was closed before your answer went out, so it was not sent.',
      tone: 'warning',
    });
  });
});

function desktopExit() {
  let flush: (() => Promise<boolean>) | undefined;
  window.koda = {
    platform: 'linux',
    requestPort: vi.fn(),
    quit: vi.fn(),
    onAnswerFlush: (handler) => {
      flush = handler;
    },
  };
  connectAnswerNotice();
  if (!flush) throw new Error('missing desktop flush handler');
  return flush;
}

describe('desktop unload (L01 §5.5)', () => {
  it('posts held answers immediately and declines to exit on refusal, leaving a notice', async () => {
    const exit = desktopExit();
    const send = vi.fn(() => {
      expect(isUnloading()).toBe(true);
      return Promise.resolve(false);
    });
    holdAnswer('apr_one', {}, send);
    const pending = exit();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await pending).toBe(false);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(await exit()).toBe(true);
  });

  it('awaits a send already in flight and takes a new choice made while waiting', async () => {
    const exit = desktopExit();
    let complete!: (ok: boolean) => void;
    holdAnswer(
      'apr_one',
      {},
      () =>
        new Promise<boolean>((resolve) => {
          complete = resolve;
        }),
    );
    const navigation = flushHeldAnswers();
    const finished = vi.fn();
    const leaving = exit().then(finished);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finished).not.toHaveBeenCalled();
    const next = vi.fn().mockResolvedValue(true);
    holdAnswer('apr_one', {}, next);
    complete(false);
    await Promise.all([navigation, leaving]);
    expect(finished).toHaveBeenCalledExactlyOnceWith(true);
    expect(next).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it('holds a desktop reload for the handshake only while something is pending', async () => {
    const exit = desktopExit();
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer('dec_one', {}, send);
    const reload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(reload()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(await exit()).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(reload()).toBe(true);
  });
});
