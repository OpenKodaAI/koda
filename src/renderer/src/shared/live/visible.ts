/** True while nobody can see the page: a minimised or hidden window, a page in the background. */
export const isHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

/**
 * Runs `start` while the page is visible and what it returned when it no longer is, so a window that
 * nobody sees keeps no timer (L27 B12). The function that comes back ends both.
 */
export function whileVisible(start: () => () => void): () => void {
  let stop: (() => void) | undefined;
  const sync = () => {
    if (isHidden()) {
      stop?.();
      stop = undefined;
    } else stop ??= start();
  };
  sync();
  document.addEventListener('visibilitychange', sync);
  return () => {
    document.removeEventListener('visibilitychange', sync);
    stop?.();
    stop = undefined;
  };
}

/** Calls `run` every `ms` while the page is visible, and at once when it becomes visible again. */
export function everyWhileVisible(ms: number, run: () => void): () => void {
  let first = true;
  return whileVisible(() => {
    if (!first) run();
    first = false;
    const id = window.setInterval(run, ms);
    return () => window.clearInterval(id);
  });
}
