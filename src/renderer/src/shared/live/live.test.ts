import { act, renderHook } from '@testing-library/react';
import { appStartedAt, clockNow, liveUpdatesEnabled, useNow } from '.';

function setSearch(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

describe('@/shared/live', () => {
  afterEach(() => {
    setSearch('');
    vi.useRealTimers();
  });

  it('is live unless ?live=off', () => {
    expect(liveUpdatesEnabled()).toBe(true);
    setSearch('?live=off');
    expect(liveUpdatesEnabled()).toBe(false);
  });

  it('freezes the clock at app start under ?live=off', () => {
    setSearch('?live=off');
    expect(clockNow()).toBe(appStartedAt());
  });

  it('ticks useNow only while live', () => {
    vi.useFakeTimers();
    setSearch('?live=off');
    const frozen = renderHook(() => useNow(1000));
    act(() => vi.advanceTimersByTime(5000));
    expect(frozen.result.current).toBe(appStartedAt());

    setSearch('');
    const live = renderHook(() => useNow(1000));
    const before = live.result.current;
    act(() => vi.advanceTimersByTime(5000));
    expect(live.result.current).toBeGreaterThan(before);
  });

  it('L27 AC 4: keeps no timer while the page is hidden, and is right when it is visible again', () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const turn = (value: boolean) => {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const live = renderHook(() => useNow(1_000));
    const before = live.result.current;
    act(() => turn(true));
    expect(vi.getTimerCount()).toBe(0);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(live.result.current).toBe(before);
    act(() => turn(false));
    expect(live.result.current).toBe(before + 60_000);
    expect(vi.getTimerCount()).toBe(1);
    live.unmount();
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockRestore();
  });
});
