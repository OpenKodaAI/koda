import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useBarPace } from './use-bar-pace';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('L27 B21: patches and the clock together change the bar at most once in a second', () => {
  let drawn = 0;
  const { result, unmount } = renderHook(() => {
    drawn += 1;
    return useBarPace<number>();
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const patch = () => act(() => result.current.update((before = 0) => before + 1));
  const start = Date.now();

  // The first one is there at once: the bar has nothing before it.
  drawn = 0;
  patch();
  expect(result.current.value).toBe(1);
  expect(drawn).toBe(1);

  for (let n = 0; n < 40; n++) {
    pass(250);
    patch();
  }
  expect(drawn).toBeLessThanOrEqual(11);
  pass(1_000);
  expect(result.current.value).toBe(41);

  // Nothing comes: only the clock goes on, and it needs no second hand.
  drawn = 0;
  for (let n = 0; n < 60; n++) pass(1_000);
  expect(drawn).toBe(12);
  expect(result.current.now - start).toBeGreaterThan(65_000);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('L27 B21, R5680: the second counts from the change that was drawn, however long the drawing took', () => {
  const commits: number[] = [];
  let slow = 0;
  const { result, unmount } = renderHook(() => {
    const bar = useBarPace<number>();
    // The time that the first drawing of a busy window takes.
    if (slow > 0) vi.advanceTimersByTime(slow);
    slow = 0;
    useLayoutEffect(() => void commits.push(Date.now()), [bar.value]);
    return bar;
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  commits.length = 0;
  slow = 200;
  act(() => result.current.update(() => 1));
  for (let n = 2; n < 60; n++) {
    act(() => result.current.update(() => n));
    pass(50);
  }
  expect(commits.length).toBeGreaterThan(2);
  for (const [at, time] of commits.slice(1).entries())
    expect(time - (commits[at] ?? 0)).toBeGreaterThanOrEqual(1_000);
  unmount();
});

it('L27 AC 4, R5680: a hidden bar takes the changes, sets no timer and shows them when it is seen', () => {
  const { result, unmount } = renderHook(() => useBarPace<number>());
  act(() => result.current.update(() => 1));
  act(() => void vi.advanceTimersByTime(1_000));
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  act(() => result.current.update(() => 2));
  expect(vi.getTimerCount()).toBe(0);
  hidden.mockReturnValue(false);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  act(() => void vi.advanceTimersByTime(1_000));
  expect(result.current.value).toBe(2);
  hidden.mockRestore();
  unmount();
});

it('L27 B21: a clock of the computer that stands still or goes back holds no change up', () => {
  const { result, unmount } = renderHook(() => useBarPace<number>());
  act(() => result.current.update(() => 1));
  const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 3_600_000);
  const steady = vi.spyOn(performance, 'now').mockReturnValue(performance.now());
  act(() => result.current.update(() => 2));
  act(() => void vi.advanceTimersByTime(1_000));
  expect(result.current.value).toBe(2);
  act(() => result.current.update(() => 3));
  act(() => void vi.advanceTimersByTime(1_000));
  expect(result.current.value).toBe(3);
  wall.mockRestore();
  steady.mockRestore();
  unmount();
});
