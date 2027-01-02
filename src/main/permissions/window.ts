import { join } from 'node:path';
import { BrowserWindow, session, type NativeImage, type Session } from 'electron';
import * as z from 'zod';
import { GUIDE_ACTS, GUIDE_CHANNELS, type GuideView } from '@koda/contracts/desktop-ipc';
import { asSurface } from '../computer/electron-surface';
import { isolatedPreferences } from '../hardening';
import { APP_ORIGIN, serveRenderer } from '../protocol';
import type { GuideEvents, GuideWindow } from './guide';
import { GUIDE_WIDTH } from './placement';

const ActSchema = z.enum(GUIDE_ACTS);
const HeightSchema = z.number().min(0).max(2_000);

let own: Session | undefined;

/** A session of its own in memory. It reaches the files of the UI and nothing else. */
function guideSession(rendererDir: string, devOrigin: string | undefined): Session {
  if (own) return own;
  own = session.fromPartition('koda-guide');
  const from = devOrigin ? [`${devOrigin}/`, `${devOrigin.replace(/^http/, 'ws')}/`] : [];
  const allowed = [`${APP_ORIGIN}/`, 'data:', 'devtools:', ...from];
  own.webRequest.onBeforeRequest(({ url }, reply) =>
    reply({ cancel: !allowed.some((start) => url.startsWith(start)) }),
  );
  own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.setDisplayMediaRequestHandler((_request, answer) => answer(null));
  if (!devOrigin) serveRenderer(rendererDir, own.protocol);
  return own;
}

/**
 * The window of the guide (`docs/spec/16-permissions.md` §5). Its page gets words and pictures and
 * answers with one word of a short list. It has no port to the Core, and it names no file: what a
 * drag carries comes from `guide.ts`.
 */
export function openGuideWindow(options: {
  rendererDir: string;
  devServerUrl: string | undefined;
  /** The picture under the pointer during a drag. macOS starts none without one. */
  icon(): NativeImage;
  events: GuideEvents;
  log(message: string): void;
}): GuideWindow {
  const { events } = options;
  const origin = options.devServerUrl ? new URL(options.devServerUrl).origin : undefined;
  const window = new BrowserWindow({
    width: GUIDE_WIDTH,
    height: 320,
    show: false,
    frame: false,
    transparent: true,
    // The page draws the card and its shadow.
    hasShadow: false,
    // macOS: an `NSPanel` that takes the keyboard without bringing Koda to the front.
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    webPreferences: {
      ...isolatedPreferences(),
      session: guideSession(options.rendererDir, origin),
      preload: join(import.meta.dirname, '../preload/permission-guide.cjs'),
    },
  });
  asSurface(window);
  window.setAlwaysOnTop(true, 'floating');
  // The settings can open on another desktop than the one with Koda. A full-screen app has none.
  if (process.platform === 'darwin')
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: false,
      skipTransformProcessType: true,
    });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());

  let closed = false;
  let view: GuideView | undefined;
  let loaded = false;
  const lost = () => {
    if (closed) return;
    closed = true;
    events.gone();
    if (!window.isDestroyed()) window.destroy();
  };
  window.on('closed', lost);
  contents.on('render-process-gone', lost);
  // Only a person moves it this way: `setBounds` sends no such event.
  window.on('will-move', () => events.moved());

  const hear = (channel: string, listener: (payload: unknown) => void) =>
    contents.ipc.on(channel, (event, payload: unknown) => {
      if (!closed && event.senderFrame === contents.mainFrame) listener(payload);
    });
  hear(GUIDE_CHANNELS.act, (raw) => {
    const act = ActSchema.safeParse(raw);
    if (act.success) events.act(act.data);
  });
  hear(GUIDE_CHANNELS.height, (raw) => {
    const height = HeightSchema.safeParse(raw);
    if (height.success) events.height(Math.ceil(height.data));
  });

  void window.loadURL(`${origin ?? APP_ORIGIN}/guide.html`).then(
    () => {
      loaded = true;
      if (!closed && view) contents.send(GUIDE_CHANNELS.view, view);
    },
    () => {
      options.log('the page of the permission guide did not load');
      lost();
    },
  );

  return {
    show(next) {
      view = next;
      if (!closed && loaded) contents.send(GUIDE_CHANNELS.view, next);
    },
    place: (box) => void (closed || window.setBounds(box)),
    resize(height) {
      if (!closed) window.setBounds({ ...window.getBounds(), height });
    },
    reveal: () => void (closed || window.isVisible() || window.showInactive()),
    hide: () => void (closed || window.hide()),
    drag(path) {
      if (closed) return;
      try {
        contents.startDrag({ file: path, icon: options.icon() });
      } catch {
        // The buttons lead to the same place.
        options.log('the drag of the app did not start');
      }
    },
    close() {
      if (closed) return;
      closed = true;
      window.destroy();
    },
  };
}
