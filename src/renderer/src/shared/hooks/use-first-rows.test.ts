import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFirstRows } from './use-first-rows';

afterEach(() => vi.unstubAllGlobals());

function idleMoments() {
  const waiting = new Map<number, () => void>();
  let id = 0;
  vi.stubGlobal('requestIdleCallback', (run: () => void) => (waiting.set(++id, run), id));
  vi.stubGlobal('cancelIdleCallback', (gone: number) => waiting.delete(gone));
  return {
    waiting,
    pass: () =>
      act(() => {
        const due = [...waiting.values()];
        waiting.clear();
        for (const run of due) run();
      }),
  };
}

it('L27 B5, R5685: draws the first rows, then all of them in idle moments, and asks no more', () => {
  const { waiting, pass } = idleMoments();
  const { result, rerender, unmount } = renderHook(({ total }) => useFirstRows(total, 10), {
    initialProps: { total: 30 },
  });
  expect(result.current).toBe(10);
  pass();
  expect(result.current).toBe(22);
  pass();
  expect(result.current).toBe(30);
  expect(waiting.size).toBe(0);
  // A row that comes later is there with the next frame.
  rerender({ total: 31 });
  expect(result.current).toBe(31);
  rerender({ total: 100 });
  expect(waiting.size).toBe(1);
  unmount();
  expect(waiting.size).toBe(0);
});

it('L27 B5: a short list and a browser without idle moments have everything at once', () => {
  expect(renderHook(() => useFirstRows(40, 10)).result.current).toBe(40);
  const { waiting } = idleMoments();
  expect(renderHook(() => useFirstRows(8, 10)).result.current).toBe(8);
  expect(waiting.size).toBe(0);
});
