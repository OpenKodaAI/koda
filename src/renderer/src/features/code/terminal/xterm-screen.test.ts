import { expect, it, vi } from 'vitest';
import { display } from './terminal-test-fixture';

it('L20 §9.7: returning to the original size while resize is pending does not leave the shell wider than the pane', async () => {
  const { openScreen } = await import('./xterm-screen');
  let measure = () => {};
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const widths: number[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const handle = openScreen(
    document.createElement('div'),
    { cols: 80, rows: 24 },
    { writable: false, active: false, resizable: true, scrollback: 2000 },
    {
      write: async () => true,
      attach: () => () => {},
      fail: vi.fn(),
      link: vi.fn(),
      status: vi.fn(),
      resize: async ({ cols }) => {
        widths.push(cols);
        if (cols === 156) await hold;
        return true;
      },
    },
  );
  try {
    await Promise.resolve();
    display.cols = 156;
    measure();
    display.cols = 134;
    measure();
    display.cols = 124;
    measure();
    expect(widths).toEqual([124, 156]);
    release();
    await vi.waitFor(() => expect(widths).toEqual([124, 156, 124]), { timeout: 250 });
  } finally {
    release();
    handle.dispose();
    display.cols = 124;
    vi.unstubAllGlobals();
  }
});
