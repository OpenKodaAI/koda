import { EventEmitter } from 'node:events';
import type { BrowserWindowConstructorOptions } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const created: BrowserWindowConstructorOptions[] = [];
const contents = Object.assign(new EventEmitter(), {
  setWindowOpenHandler: vi.fn(),
  isLoadingMainFrame: vi.fn(() => false),
  getURL: vi.fn(() => ''),
});
vi.mock('electron', () => ({
  BrowserWindow: class extends EventEmitter {
    constructor(options: BrowserWindowConstructorOptions) {
      super();
      created.push(options);
    }
    id = 1;
    webContents = contents;
    loadURL = vi.fn(() => Promise.resolve());
    isDestroyed = () => false;
  },
  app: { isPackaged: false },
  nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false }),
  shell: {},
  protocol: {},
  session: {},
}));
const { createMainWindow, navigateChat } = await import('./window');

function prevented(
  event: 'will-navigate' | 'will-redirect' | 'will-frame-navigate',
  url: string,
  isMainFrame = true,
) {
  const preventDefault = vi.fn();
  contents.emit(event, { url, isMainFrame, preventDefault }, url);
  return preventDefault.mock.calls.length > 0;
}

describe('L03 §5.8: main-window navigation', () => {
  beforeEach(() => {
    contents.removeAllListeners();
  });

  it('lets the driver observe only the first document and only in an opted-in test', () => {
    const harness = globalThis as { kodaFirstNavigation?: { id: number; start(): void } };
    process.argv.push('--koda-test-wait-for-window');
    try {
      const first = createMainWindow(undefined);
      expect(first.loadURL).toHaveBeenCalledExactlyOnceWith('about:blank');
      const gate = harness.kodaFirstNavigation;
      expect(gate?.id).toBe(first.id);
      gate?.start();
      gate?.start();
      expect(first.loadURL).toHaveBeenCalledTimes(2);
      expect(first.loadURL).toHaveBeenLastCalledWith('app://koda/index.html');
      expect(harness.kodaFirstNavigation).toBeUndefined();
      expect(createMainWindow(undefined).loadURL).toHaveBeenCalledExactlyOnceWith(
        'app://koda/index.html',
      );
    } finally {
      process.argv.pop();
      delete harness.kodaFirstNavigation;
    }
  });

  it('loads the initial target, coalesces launches during boot and leaves repeated targets alone', () => {
    const route = '/chat/cnv_01JF0000000000000000000000';
    const base = 'app://koda/index.html#' + route;
    const message = '?message=msg_01JF0000000000000000000000';
    const session = '?session=ses_01JF0000000000000000000000';
    const window = createMainWindow(undefined, route);
    expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(base);
    contents.isLoadingMainFrame.mockReturnValue(true);
    navigateChat(window, undefined, route + message);
    navigateChat(window, undefined, route + session);
    expect(window.loadURL).toHaveBeenCalledOnce();
    expect(contents.listenerCount('did-finish-load')).toBe(1);

    contents.isLoadingMainFrame.mockReturnValue(false);
    contents.emit('did-finish-load');
    expect(window.loadURL).toHaveBeenLastCalledWith(base + session);
    contents.getURL.mockReturnValue(base + session);
    navigateChat(window, undefined, route + session);
    expect(window.loadURL).toHaveBeenCalledTimes(2);
  });

  it('L03 §5.8: gives the startup window the same restrictive preferences with no preload', async () => {
    const { supervisorUi } = await import('./dialogs');
    const { mainStrings } = await import('./strings');
    createMainWindow(undefined);
    const desktop = created.at(-1)?.webPreferences;
    supervisorUi(mainStrings('en'), {
      restart: vi.fn(),
      retry: vi.fn(),
      quit: vi.fn(),
      ...{ dataDir: 'unused', recovery: vi.fn(), goBack: vi.fn() },
    }).updating(true);
    const startup = created.at(-1)?.webPreferences;
    expect(desktop?.sandbox).toBe(true);
    expect(desktop?.navigateOnDragDrop).toBe(false);
    // What the page is told of the window is not a permission.
    const { preload, additionalArguments } = desktop ?? {};
    expect({ ...startup, preload, additionalArguments }).toEqual(desktop);
    expect(startup?.preload).toBeUndefined();
    expect(
      contents.setWindowOpenHandler.mock.lastCall?.[0]({ url: 'https://blocked.frames.test/' }),
    ).toEqual({ action: 'deny' });
  });

  it('R5871: paints every window in the theme of the system before its page does', async () => {
    const { supervisorUi } = await import('./dialogs');
    const { mainStrings } = await import('./strings');
    const { FRAME, frameOptions } = await import('./window-frame');
    createMainWindow(undefined);
    const main = created.at(-1);
    // The material, and with it what the page is told, is that of the system this runs on.
    expect(main).toMatchObject({ show: false, ...frameOptions() });
    const ui = supervisorUi(mainStrings('en'), {
      restart: vi.fn(),
      retry: vi.fn(),
      quit: vi.fn(),
      ...{ dataDir: 'unused', recovery: vi.fn(), goBack: vi.fn() },
    });
    ui.updating(true);
    expect(created.at(-1)?.backgroundColor).toBe(FRAME.light);
  });

  it('keeps the trusted development origin and base path when a route arrives', () => {
    const dev = 'http://localhost:5173/renderer/';
    const route = '/chat/cnv_01JF0000000000000000000000';
    const window = createMainWindow(dev);
    navigateChat(window, dev, route);
    expect(window.loadURL).toHaveBeenLastCalledWith(dev + '#' + route);
  });

  it('keeps the custom app origin, including reloads and local redirects', () => {
    createMainWindow(undefined);
    for (const event of ['will-navigate', 'will-redirect'] as const) {
      expect(prevented(event, 'app://koda/index.html#/home')).toBe(false);
      for (const url of [
        'https://x/',
        'app://koda@x/',
        'app://koda.local/',
        'file:///index.html',
        'blob:app://koda/1',
        'koda-img://proxy/1',
        'koda-frame://one/',
        'koda-artifact://one/',
      ]) {
        expect(prevented(event, url), url).toBe(true);
      }
    }
  });

  it('accepts only the configured origin in development', () => {
    createMainWindow('http://localhost:5173/');
    for (const event of ['will-navigate', 'will-redirect'] as const) {
      expect(prevented(event, 'http://localhost:5173/index.html')).toBe(false);
      expect(prevented(event, 'http://localhost:51730/')).toBe(true);
      expect(prevented(event, 'app://koda/index.html')).toBe(true);
    }
  });

  it('refuses frame navigation and redirects without a live registration', () => {
    createMainWindow(undefined);
    for (const event of ['will-frame-navigate', 'will-redirect'] as const) {
      for (const url of [
        'https://x/',
        'koda-frame://one/',
        'koda-artifact://one/',
        'app://koda/index.html',
      ]) {
        expect(prevented(event, url, false), url).toBe(true);
      }
    }
  });
});
