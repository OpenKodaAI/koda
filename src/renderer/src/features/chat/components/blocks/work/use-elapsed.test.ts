import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useElapsed } from './use-elapsed';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const pass = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1_000));

it('counts on from what the Core said last, and never the same second twice', () => {
  const { result, rerender } = renderHook(({ start }) => useElapsed(start, true), {
    initialProps: { start: 0 },
  });
  pass(10);
  expect(result.current).toBe(10);
  // A new step: the Core says how long the work has lasted until now.
  rerender({ start: 10 });
  expect(result.current).toBe(10);
  pass(3);
  expect(result.current).toBe(13);
});

it('stands still when the work is over', () => {
  const { result } = renderHook(() => useElapsed(38, false));
  pass(5);
  expect(result.current).toBe(38);
});
