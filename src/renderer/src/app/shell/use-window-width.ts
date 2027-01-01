import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/** Current window inner width, updated on resize. */
export function useWindowWidth(): number {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth,
    () => 1440,
  );
}

/** A phone, or a window as narrow as one: one column, with the sidebar over the page. */
export const NARROW_BELOW = 700;

/** Below this width the right panel floats over the page instead of pushing it. */
export const OVERLAY_BELOW = 1240;
