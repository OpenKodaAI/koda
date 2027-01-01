import { renderHook } from '@testing-library/react';
import { useTimeouts } from './use-timeouts';

describe('useTimeouts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs a call later', () => {
    const fn = vi.fn();
    const { result } = renderHook(() => useTimeouts());
    result.current.later(fn, 100);
    vi.advanceTimersByTime(99);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledOnce();
  });

  it('cancels one call, or all of them', () => {
    const a = vi.fn();
    const b = vi.fn();
    const { result } = renderHook(() => useTimeouts());
    const cancel = result.current.later(a, 100);
    result.current.later(b, 100);
    cancel();
    vi.advanceTimersByTime(100);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledOnce();
    result.current.later(b, 50);
    result.current.clear();
    vi.advanceTimersByTime(50);
    expect(b).toHaveBeenCalledOnce();
  });

  it('cancels everything pending on unmount', () => {
    const fn = vi.fn();
    const { result, unmount } = renderHook(() => useTimeouts());
    result.current.later(fn, 100);
    unmount();
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
  });

  it('keeps stable functions across renders', () => {
    const { result, rerender } = renderHook(() => useTimeouts());
    const first = result.current.later;
    rerender();
    expect(result.current.later).toBe(first);
  });
});
