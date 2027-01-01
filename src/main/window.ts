import { join } from 'node:path';
import { BrowserWindow, shell } from 'electron';
import type { FrameAccess } from './frame-access';
import { openWindowLink } from './external-links';
import { hardenNavigation, isolatedPreferences } from './hardening';
import { APP_ORIGIN } from './protocol';

let initial = true;
const isMac = process.platform === 'darwin';

/** Creates the main window: sandboxed renderer, no navigation away, external links in the OS. */
export function createMainWindow(
  devServerUrl: string | undefined,
  route?: string,
  frames?: FrameAccess,
): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#0b0b0c',
    // The renderer draws its own title bar; the OS only contributes window controls.
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 16, y: 14 },
    titleBarOverlay: isMac ? false : { color: '#00000000', symbolColor: '#b4b4b8', height: 40 },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      ...isolatedPreferences(),
    },
  });

  window.once('ready-to-show', () => window.show());

  window.webContents.setWindowOpenHandler(({ url }) =>
    openWindowLink(url, (allowed) => void shell.openExternal(allowed)),
  );

  hardenNavigation(window.webContents, devServerUrl, frames);

  const navigate = () => void window.loadURL(rendererUrl(devServerUrl, route));
  // Electron can commit the first document before the test driver has attached to its target.
  if (__KODA_TEST_HOOKS__ && initial && process.argv.includes('--koda-test-wait-for-window')) {
    initial = false;
    const harness = globalThis as { kodaFirstNavigation?: { id: number; start(): void } };
    const gate = {
      id: window.id,
      start() {
        if (harness.kodaFirstNavigation !== gate) return;
        delete harness.kodaFirstNavigation;
        if (!window.isDestroyed()) navigate();
      },
    };
    harness.kodaFirstNavigation = gate;
    // A new WebContents without a committed document can have no observable renderer target.
    void window.loadURL('about:blank');
    window.once('closed', () => {
      if (harness.kodaFirstNavigation === gate) delete harness.kodaFirstNavigation;
    });
  } else {
    navigate();
  }

  return window;
}

function rendererUrl(devServerUrl: string | undefined, route?: string) {
  const url = new URL(devServerUrl ?? `${APP_ORIGIN}/index.html`);
  if (route) url.hash = route;
  return url.href;
}

const pending = new WeakMap<BrowserWindow, string>();

/** Only the hash changes. Avoid cancelling an in-flight boot or reloading a repeated target. */
export function navigateChat(
  window: BrowserWindow,
  devServerUrl: string | undefined,
  route: string,
): void {
  const contents = window.webContents;
  if (contents.isLoadingMainFrame()) {
    if (!pending.has(window)) {
      contents.once('did-finish-load', () => {
        const latest = pending.get(window);
        pending.delete(window);
        if (latest && !window.isDestroyed()) navigateChat(window, devServerUrl, latest);
      });
    }
    pending.set(window, route);
    return;
  }
  const target = rendererUrl(devServerUrl, route);
  if (contents.getURL() !== target) void window.loadURL(target);
}
