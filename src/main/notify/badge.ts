/** What draws a number on the app (`nativeBadge` in `desk.ts`). */
export interface BadgeSurface {
  platform: NodeJS.Platform;
  /** macOS and Linux with a Unity launcher. */
  setCount(count: number): boolean;
  /** Windows: the overlay of every open window. */
  setOverlay(count: number): void;
}

/** The app badge (L25 §5.12). 0 removes it. */
export function createBadge(surface: BadgeSurface) {
  let count = 0;
  const apply = () => {
    if (surface.platform !== 'win32') return surface.setCount(count);
    surface.setOverlay(count);
    return true;
  };
  return {
    set(next: number): boolean {
      count = next;
      return apply();
    },
    /** An overlay belongs to a window, so a new one starts without it. */
    windowOpened(): void {
      if (surface.platform === 'win32') apply();
    },
  };
}
