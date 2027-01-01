/** What `focusOrOpen` needs of a window (an Electron `BrowserWindow`). */
export interface FocusableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/**
 * A second launch (L01 §5.1): focus the first window, or open one when none exists (macOS after
 * the last window closed, or the app kept running in the background, §5.5).
 */
export function focusOrOpen(windows: readonly FocusableWindow[], open: () => void): void {
  const window = windows[0];
  if (!window) {
    open();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
