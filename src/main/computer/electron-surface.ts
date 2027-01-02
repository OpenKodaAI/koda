import { join } from 'node:path';
import { BrowserWindow, session, type Session, type WebContents } from 'electron';
import { isolatedPreferences } from '../hardening';
import type { Box } from './own-windows';
import type { Surface } from './surface';

let isolated: Session | undefined;

/** A session of its own in memory. Nothing in it reaches a network or gets a permission. */
function ownSession(): Session {
  if (isolated) return isolated;
  isolated = session.fromPartition('koda-computer');
  isolated.webRequest.onBeforeRequest(({ url }, reply) =>
    reply({ cancel: !url.startsWith('data:') && !url.startsWith('devtools:') }),
  );
  isolated.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.setDisplayMediaRequestHandler((_request, answer) => answer(null));
  return isolated;
}

const surfaces = new WeakMap<Surface, WebContents>();
const windows = new WeakSet<BrowserWindow>();

/** The sign, the panel and the mark are no windows a person opened. */
export const isSurface = (window: BrowserWindow): boolean => windows.has(window);
/** Another small window of Koda that no person opened as a window of the app. */
export const asSurface = (window: BrowserWindow): void => void windows.add(window);
export const contentsOf = (surface: Surface): WebContents | undefined => surfaces.get(surface);

/** A frameless window above everything that never takes the focus (L23 §5.7). */
export function openSurface(options: {
  box: Box;
  page: string;
  preload?: 'computer-indicator' | 'computer-panel';
  /** False for the mark, which a capture has to see. */
  secret?: boolean;
}): Surface {
  const window = new BrowserWindow({
    ...options.box,
    show: false,
    frame: false,
    // macOS: an `NSPanel` that does not activate Koda. X11: above, and no input focus.
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    webPreferences: {
      ...isolatedPreferences(),
      session: ownSession(),
      ...(options.preload
        ? { preload: join(import.meta.dirname, `../preload/${options.preload}.cjs`) }
        : {}),
    },
  });
  windows.add(window);
  window.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin')
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (options.secret !== false) window.setContentProtection(true);
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());

  let closed = false;
  let gone: (() => void) | undefined;
  const lost = () => {
    if (closed) return;
    closed = true;
    gone?.();
    if (!window.isDestroyed()) window.destroy();
  };
  window.on('closed', lost);
  contents.on('render-process-gone', lost);

  const ready = window.loadURL(options.page).then(
    () => undefined,
    () => lost(),
  );
  const surface: Surface = {
    ready,
    send: (channel, payload) => {
      if (!closed) contents.send(channel, payload);
    },
    // Only this window can send here.
    on: (channel, listener) => {
      contents.ipc.on(channel, (event, payload: unknown) => {
        if (!closed && event.senderFrame === contents.mainFrame) listener(payload);
      });
    },
    place: (box) => {
      if (!closed) window.setBounds(box);
    },
    show: () => {
      if (!closed) window.showInactive();
    },
    passClicks: (pass) => {
      if (closed) return;
      if (pass) window.setIgnoreMouseEvents(true, { forward: true });
      else window.setIgnoreMouseEvents(false);
    },
    onGone: (listener) => void (gone = listener),
    close: () => {
      if (closed) return;
      closed = true;
      window.destroy();
    },
  };
  surfaces.set(surface, contents);
  return surface;
}
