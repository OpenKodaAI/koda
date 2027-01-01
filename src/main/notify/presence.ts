import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { MainClock } from '../crash-history';

export type PresenceMessage = Extract<MainToCoreMessage, { type: 'presence' }>;

/** One of the app's windows, as presence sees it. */
export interface PresenceWindow {
  id: string;
  focused(): boolean;
  /** The document's address, or null while the window is hidden. */
  url(): string | null;
}

/** L25 §5.10. */
export const REPORT_MS = 15_000;
const ROUTE_MAX = 512;

/** The renderer keeps its route in the hash. */
export function routeOf(url: string | null): string | null {
  const route = url?.split('#', 2)[1];
  return route?.startsWith('/') && route.length <= ROUTE_MAX ? route : null;
}

/**
 * Tells the Core which window is in use and what it shows (L25 §5.10): at every focus, blur and
 * change of route, and every 15 seconds while a window is focused. A Core that restarted hears it
 * with the next of these.
 */
export function createPresenceReporter(deps: {
  clock: MainClock;
  /** Seconds since the last input anywhere on the computer. */
  idleSeconds(): number;
  windows(): PresenceWindow[];
  post(message: PresenceMessage): void;
}) {
  const { clock } = deps;
  let cancel: (() => void) | undefined;

  function report(window: PresenceWindow): void {
    deps.post({
      type: 'presence',
      windowId: window.id,
      focused: window.focused(),
      visibleRoute: routeOf(window.url()),
      lastInputAt: new Date(clock.now() - deps.idleSeconds() * 1_000).toISOString(),
    });
  }

  function reportAll(): void {
    cancel?.();
    cancel = undefined;
    const windows = deps.windows();
    for (const window of windows) report(window);
    if (windows.some((window) => window.focused())) cancel = clock.setTimer(REPORT_MS, reportAll);
  }

  return {
    changed: reportAll,
    /** The window is gone, and so is its focus. */
    closed(id: string): void {
      report({ id, focused: () => false, url: () => null });
      reportAll();
    },
  };
}
