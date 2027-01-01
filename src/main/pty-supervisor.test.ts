import { EventEmitter } from 'node:events';
import { BrowserWindow, utilityProcess, type UtilityProcess } from 'electron';
import { it, expect, vi } from 'vitest';
import { realMainClock } from './crash-history';
import { attachPtyHost, supervisePty } from './pty-supervisor';
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: new EventEmitter(),
    BrowserWindow: { getAllWindows: vi.fn() },
    utilityProcess: { fork: vi.fn() },
    MessageChannelMain: class {
      port1 = { close: vi.fn() };
      port2 = { close: vi.fn() };
    },
  };
});

it('L20 §5.13: each PTY host releases every observer on a surviving window', () => {
  vi.useFakeTimers();
  const win = Object.assign(new EventEmitter(), {
    isVisible: () => true,
    isMinimized: () => false,
  });
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([win as unknown as BrowserWindow]);
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
  vi.mocked(utilityProcess.fork).mockReturnValue(child as unknown as UtilityProcess);
  const core = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  try {
    attachPtyHost(core as unknown as UtilityProcess);
    for (const delay of [500, 1000, 2000]) {
      child.emit('spawn');
      expect(win.listenerCount('show')).toBe(1);
      child.emit('exit');
      expect(win.eventNames()).toEqual([]);
      vi.advanceTimersByTime(delay);
    }
    child.emit('spawn');
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
    win.emit('closed');
    expect(win.eventNames()).toEqual([]);
    expect(child.postMessage).toHaveBeenLastCalledWith({ op: 'visible', visible: false });
    child.emit('exit');
  } finally {
    core.emit('exit');
    vi.useRealTimers();
  }
});
it('L20 AC 17: backs off across PTY host generations and cancels a pending restart on Core exit', () => {
  vi.useFakeTimers();
  try {
    const run = vi.fn((_epoch: number, _fail: () => void) => vi.fn());
    const stop = supervisePty(realMainClock, run);
    run.mock.calls[0]?.[1]();
    vi.advanceTimersByTime(499);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run.mock.calls[1]?.[0]).toBe(2);
    run.mock.calls[1]?.[1]();
    vi.advanceTimersByTime(999);
    stop();
    vi.advanceTimersByTime(60000);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
