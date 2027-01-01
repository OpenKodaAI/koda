import { useLayoutEffect, type RefObject } from 'react';

/** How long a page may still grow under a link that names one of its sections. */
const SETTLE_MS = 1_200;

/**
 * Brings the element marked `data-section="<section>"` to the top when a link names it. Rows that
 * arrive later push it down, so it is followed until the person takes over.
 */
export function useScrollToSection(
  root: RefObject<HTMLElement | null>,
  section: string | undefined,
  /** Changes with the page, so the same section on another page is found again. */
  page: string,
): void {
  useLayoutEffect(() => {
    const element = root.current;
    const target = section && element?.querySelector(`[data-section="${section}"]`);
    if (!element || !target) return;
    const settle = () => target.scrollIntoView({ block: 'start' });
    settle();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(settle);
    watcher.observe(element);
    const stop = () => watcher.disconnect();
    const timer = window.setTimeout(stop, SETTLE_MS);
    const events = ['wheel', 'pointerdown', 'keydown'] as const;
    events.forEach((name) => window.addEventListener(name, stop, { once: true }));
    return () => {
      stop();
      window.clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, stop));
    };
  }, [root, section, page]);
}
