import type { Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import { navigate, type Watched } from './navigation';
import type { PageState } from './page-state';

const never = () => new Promise<never>(() => undefined);
const URL_ = 'http://a.test/';
const unhandled = vi.fn();

/** A page whose steps the test decides. The real ones are in `engine.chromium.test.ts`. */
function watched(
  clock: FakeClock,
  over: { settled?: () => Promise<void>; title?: () => Promise<string> } = {},
) {
  const goto = vi.fn(() => Promise.resolve({ status: () => 200 }));
  const page = { goto, title: over.title ?? (() => Promise.resolve('T')), url: () => URL_ };
  const state = {
    page: page as unknown as Page,
    crashed: () => false,
    onCrash: () => () => undefined,
    begin: () => undefined,
    attempts: () => 0,
    blocked: () => null,
    settled: over.settled ?? (() => Promise.resolve()),
    cdp: () => Promise.resolve({ send: () => Promise.resolve({}) }),
  } as unknown as PageState;
  const at: Watched = { state, clock, onLost: () => () => undefined, ended: () => false };
  return { at, goto };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('a navigation ends with its caller (L23 §5.1)', () => {
  let clock: FakeClock;
  beforeEach(() => {
    clock = new FakeClock();
    process.on('unhandledRejection', unhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    unhandled.mockReset();
  });

  it('an abort ends it while it waits for the error page of the document before', async () => {
    const { at, goto } = watched(clock, { settled: never });
    const control = new AbortController();
    const outcome = navigate(at, URL_, { timeoutMs: 5_000, signal: control.signal }).catch(
      (error: unknown) => error,
    );
    await flush();
    control.abort();
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    const aborted = { code: 'browser.page_failed', messageRef: { params: { reason: 'aborted' } } };
    expect(await Promise.race([outcome, flush()])).toMatchObject(aborted);
    expect(goto).not.toHaveBeenCalled();
  });

  it('an abort ends it while it waits for the title', async () => {
    const { at } = watched(clock, { title: never });
    const control = new AbortController();
    const outcome = navigate(at, URL_, { timeoutMs: 5_000, signal: control.signal }).catch(
      (error: unknown) => error,
    );
    await flush();
    control.abort();
    await flush();
    expect(await Promise.race([outcome, flush()])).toMatchObject({ code: 'browser.page_failed' });
  });

  it.each([
    [500, 500],
    [30_000, 2_000],
  ])('with %d ms the title may take %d ms, and is empty after that', async (timeoutMs, waits) => {
    const { at } = watched(clock, { title: never });
    const { signal } = new AbortController();
    const outcome = navigate(at, URL_, { timeoutMs, signal });
    await flush();
    clock.advance(waits - 1);
    await flush();
    expect(await Promise.race([outcome, flush().then(() => 'waits')])).toBe('waits');
    clock.advance(1);
    expect(await outcome).toEqual({ url: URL_, title: '', httpStatus: 200 });
  });
});
