import type { BrowserWindow } from 'electron';
import type { MainClock } from './crash-history';

/** Crashes within `WINDOW_MS` that are answered with a new start and no question. */
const QUIET_STARTS = 3;
const WINDOW_MS = 60_000;

/**
 * Loads the page again when its process ended by itself (L01 §6). Agents and data are in the Core,
 * so nothing but unsent text is lost, and an empty window would look like the end of the work. A
 * page that cannot start at all must not start for ever, so the fourth end in a minute asks.
 */
export function recoverWindow(
  window: BrowserWindow,
  deps: {
    clock: MainClock;
    ask(): Promise<'open' | 'quit'>;
    quit(): void;
    log(message: string): void;
  },
): void {
  let ended: number[] = [];
  const load = () => {
    if (!window.isDestroyed()) window.webContents.reload();
  };
  window.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit' || window.isDestroyed()) return;
    deps.log(`the window ended (${reason})`);
    const now = deps.clock.now();
    ended = [...ended.filter((at) => now - at < WINDOW_MS), now];
    if (ended.length <= QUIET_STARTS) return load();
    void deps.ask().then((answer) => {
      ended = [];
      if (answer === 'quit') deps.quit();
      else load();
    });
  });
}
