import { describe, expect, it, vi } from 'vitest';
import { focusOrOpen, type FocusableWindow } from './focus';

function fakeWindow(minimized: boolean) {
  const calls: string[] = [];
  const window: FocusableWindow = {
    isMinimized: () => minimized,
    restore: () => void calls.push('restore'),
    show: () => void calls.push('show'),
    focus: () => void calls.push('focus'),
  };
  return { window, calls };
}

describe('second launch (L01 §5.1)', () => {
  it('opens a window when none exists (closed last window, or running in the background)', () => {
    const open = vi.fn();
    focusOrOpen([], open);
    expect(open).toHaveBeenCalledOnce();
  });

  it('restores and focuses the existing window, opening nothing', () => {
    const open = vi.fn();
    const { window, calls } = fakeWindow(true);
    focusOrOpen([window], open);
    expect(calls).toEqual(['restore', 'show', 'focus']);
    expect(open).not.toHaveBeenCalled();
  });
});
