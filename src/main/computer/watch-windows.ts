import { app, BrowserWindow, webContents } from 'electron';
import { nativeDialogOpen, onNativeDialog } from './native-dialogs';
import { windowFacts, type Box, type WindowFacts } from './own-windows';

const EVENTS = [
  ...['focus', 'blur', 'show', 'hide', 'move', 'resize', 'minimize', 'restore', 'closed'],
  ...['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'],
];

/** Watches every window of Koda: also dialogs, the sign, the panel and developer tools. */
export function watchWindows(changed: () => void): void {
  const watch = (window: BrowserWindow) => {
    const emitter: NodeJS.EventEmitter = window;
    for (const event of EVENTS) emitter.on(event, changed);
    changed();
  };
  for (const window of BrowserWindow.getAllWindows()) watch(window);
  app.on('browser-window-created', (_event, window) => watch(window));
  app.on('web-contents-created', (_event, contents) => {
    contents.on('devtools-opened', changed);
    contents.on('devtools-closed', changed);
  });
  onNativeDialog(changed);
}

export function readWindows(space: {
  located: boolean;
  displays: readonly Box[];
  toDriver(box: Box): Box;
}): WindowFacts {
  return windowFacts({
    ...space,
    // Developer tools can stand in a window that Electron names nowhere.
    unlocated:
      nativeDialogOpen() || webContents.getAllWebContents().some((c) => c.isDevToolsOpened()),
    windows: BrowserWindow.getAllWindows().map((window) => ({
      visible: () => !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
      focused: () => window.isFocused(),
      bounds: () => window.getBounds(),
    })),
  });
}
