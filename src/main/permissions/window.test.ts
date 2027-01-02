import { EventEmitter } from 'node:events';
import type { BrowserWindowConstructorOptions, NativeImage } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import { GUIDE_CHANNELS, type GuideView } from '@koda/contracts/desktop-ipc';

const created: BrowserWindowConstructorOptions[] = [];
const mainFrame = {};
let contents: ReturnType<typeof newContents>;
let window: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
let load: () => Promise<void>;
const newContents = () =>
  Object.assign(new EventEmitter(), {
    ...{ mainFrame, ipc: new EventEmitter(), send: vi.fn(), startDrag: vi.fn() },
    setWindowOpenHandler: vi.fn(),
  });
/** The session is made once, and stays. */
const served: string[] = [];
let filter: (request: { url: string }, reply: (answer: { cancel: boolean }) => void) => void;
const session = {
  webRequest: { onBeforeRequest: (next: typeof filter) => void (filter = next) },
  protocol: { handle: (scheme: string) => void served.push(scheme) },
  setPermissionRequestHandler: vi.fn(),
  setPermissionCheckHandler: vi.fn(),
  setDevicePermissionHandler: vi.fn(),
  setDisplayMediaRequestHandler: vi.fn(),
};
vi.mock('electron', () => ({
  BrowserWindow: class extends EventEmitter {
    constructor(options: BrowserWindowConstructorOptions) {
      super();
      created.push(options);
      window = this as never;
    }
    webContents = contents;
    loadURL = vi.fn(() => load());
    isDestroyed = () => false;
    isVisible = () => false;
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setBounds = vi.fn();
    getBounds = () => ({ x: 5, y: 6, width: 360, height: 300 });
    showInactive = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    hide = vi.fn();
    destroy = vi.fn();
  },
  app: { isPackaged: true },
  protocol: { handle: vi.fn() },
  net: {},
  session: { fromPartition: vi.fn(() => session) },
}));
const { openGuideWindow } = await import('./window');
const { isSurface } = await import('../computer/electron-surface');

const events = { act: vi.fn(), height: vi.fn(), moved: vi.fn(), gone: vi.fn() };
const log = vi.fn();
const view = { title: 'Let Koda see the screen' } as GuideView;
const open = () =>
  openGuideWindow({
    ...{ rendererDir: '/app/renderer', devServerUrl: undefined, events, log },
    icon: () => ({}) as NativeImage,
  });
const say = (channel: string, payload: unknown, senderFrame: unknown = mainFrame) =>
  void contents.ipc.emit(channel, { senderFrame }, payload);
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.clearAllMocks();
  created.length = 0;
  contents = newContents();
  load = () => Promise.resolve();
});

it('is a small sandboxed window that takes no focus and counts for nothing', () => {
  const guide = open();
  expect(created[0]).toMatchObject({
    ...{ show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false },
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session },
  });
  expect(created[0]?.webPreferences?.preload).toMatch(/preload[\\/]permission-guide\.cjs$/);
  guide.reveal();
  expect(window['showInactive']).toHaveBeenCalledOnce();
  expect(window['show']).not.toHaveBeenCalled();
  expect(window['focus']).not.toHaveBeenCalled();
  expect(isSurface(window as never)).toBe(true);
});

it('reaches the files of the UI and nothing else', () => {
  open();
  expect(served).toEqual(['app']);
  const passes = (url: string) => {
    let cancelled = true;
    filter({ url }, ({ cancel }) => (cancelled = cancel));
    return !cancelled;
  };
  expect(passes('app://koda/assets/guide.js')).toBe(true);
  expect(passes('data:image/png;base64,AA==')).toBe(true);
  for (const url of [
    'https://example.com/',
    'http://127.0.0.1:1/',
    'file:///etc/hosts',
    'app://x/',
  ])
    expect(passes(url)).toBe(false);
});

it('sends the last view once the page is there', async () => {
  const guide = open();
  guide.show({ ...view, title: 'Older' });
  guide.show(view);
  expect(contents.send).not.toHaveBeenCalled();
  await settle();
  expect(contents.send).toHaveBeenCalledExactlyOnceWith(GUIDE_CHANNELS.view, view);
});

it('hears only the words of the list, from its own page', () => {
  open();
  say(GUIDE_CHANNELS.act, 'finder');
  for (const wrong of ['open', '', null, { act: 'drag', path: '/etc/passwd' }, ['drag']])
    say(GUIDE_CHANNELS.act, wrong);
  say(GUIDE_CHANNELS.act, 'drag', {});
  expect(events.act.mock.calls).toEqual([['finder']]);
  say(GUIDE_CHANNELS.height, 281.4);
  for (const wrong of [-1, 1e9, Number.NaN, '300', undefined]) say(GUIDE_CHANNELS.height, wrong);
  expect(events.height.mock.calls).toEqual([[282]]);
});

it('drags the file that main names, and survives a drag that fails', () => {
  const guide = open();
  guide.drag('/Applications/Koda.app');
  expect(contents.startDrag).toHaveBeenCalledWith({
    file: '/Applications/Koda.app',
    icon: {},
  });
  contents.startDrag.mockImplementation(() => {
    throw new Error('no icon');
  });
  expect(() => guide.drag('/Applications/Koda.app')).not.toThrow();
  expect(log).toHaveBeenCalledOnce();
});

it('goes nowhere else', () => {
  open();
  const preventDefault = vi.fn();
  contents.emit('will-navigate', { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(contents.setWindowOpenHandler.mock.lastCall?.[0]()).toEqual({ action: 'deny' });
});

it('ends once, and says so only when nobody closed it', async () => {
  const guide = open();
  guide.close();
  window.emit('closed');
  expect(events.gone).not.toHaveBeenCalled();
  say(GUIDE_CHANNELS.act, 'drag');
  expect(events.act).not.toHaveBeenCalled();

  load = () => Promise.reject(new Error('no page'));
  open();
  await settle();
  window.emit('closed');
  expect(events.gone).toHaveBeenCalledOnce();
});
