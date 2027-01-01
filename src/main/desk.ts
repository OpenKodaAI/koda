import { app, nativeImage, Notification, powerMonitor, type BrowserWindow } from 'electron';
import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import { realMainClock } from './crash-history';
import { createDeskHandlers, type DeskHandlers } from './desk-handlers';
import { createBadge, type BadgeSurface } from './notify/badge';
import { BADGE_SIZE, badgeBitmap, badgeLabel } from './notify/badge-image';
import { createNotifier, type NotificationSurface } from './notify/notifier';
import { createPresenceReporter } from './notify/presence';
import { createWakeTimers } from './power/wake';
import { realWakeSystem } from './power/wake-system';
import type { MainStrings } from './strings';

const surface: NotificationSurface = {
  supported: () => Notification.isSupported(),
  create(options, on) {
    const drawing = new Notification(options);
    drawing.on('show', on.show);
    drawing.on('failed', on.failed);
    drawing.on('click', on.click);
    return drawing;
  },
};

function nativeBadge(windows: ReadonlySet<BrowserWindow>): BadgeSurface {
  return {
    platform: process.platform,
    setCount: (count) => app.setBadgeCount(count),
    setOverlay(count) {
      const size = { width: BADGE_SIZE, height: BADGE_SIZE, scaleFactor: 2 };
      const image = count === 0 ? null : nativeImage.createFromBitmap(badgeBitmap(count), size);
      for (const window of windows)
        window.setOverlayIcon(image, count === 0 ? '' : badgeLabel(count));
    },
  };
}

/**
 * Notifications, the badge, presence and wake timers over Electron. `watch` takes the windows
 * that show Koda: the dialogs of the supervisor are windows too, and say nothing about the user.
 */
export function createDesk(deps: {
  strings: MainStrings;
  open(route: string): void;
  post(message: Extract<MainToCoreMessage, { type: 'presence' | 'notify.clicked' }>): void;
}): {
  handlers: DeskHandlers;
  watch(window: BrowserWindow): void;
  /** A notification of main itself. */
  show: ReturnType<typeof createNotifier>['show'];
} {
  // Windows shows notifications only of an app it can name: the `appId` of the installer.
  if (process.platform === 'win32') app.setAppUserModelId('dev.koda.app');
  const windows = new Set<BrowserWindow>();
  const idleSeconds = () => powerMonitor.getSystemIdleTime();
  const badge = createBadge(nativeBadge(windows));
  const presence = createPresenceReporter({
    clock: realMainClock,
    idleSeconds,
    post: deps.post,
    windows: () =>
      [...windows].map((window) => ({
        id: String(window.id),
        focused: () => window.isFocused(),
        url: () =>
          !window.webContents.isDestroyed() && window.isVisible() && !window.isMinimized()
            ? window.webContents.getURL()
            : null,
      })),
  });
  const notifier = createNotifier({
    surface,
    clock: realMainClock,
    strings: deps.strings,
    open: deps.open,
    clicked: (id) => deps.post({ type: 'notify.clicked', id }),
  });
  return {
    handlers: createDeskHandlers({
      notifier,
      badge,
      wakes: createWakeTimers(realWakeSystem()),
      idleSeconds,
    }),
    show: (notice) => notifier.show(notice),
    watch(window) {
      const id = String(window.id);
      windows.add(window);
      window.on('focus', presence.changed);
      window.on('blur', presence.changed);
      window.on('show', () => {
        badge.windowOpened();
        presence.changed();
      });
      window.on('hide', presence.changed);
      window.on('minimize', presence.changed);
      window.on('restore', presence.changed);
      window.webContents.on('did-navigate-in-page', presence.changed);
      window.webContents.on('did-finish-load', presence.changed);
      window.on('closed', () => {
        windows.delete(window);
        presence.closed(id);
      });
    },
  };
}
