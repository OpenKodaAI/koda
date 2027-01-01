import { useSyncExternalStore } from 'react';
import { usePreferences } from './preferences-store';

const query = '(prefers-reduced-motion: reduce)';

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(query);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** True when either the OS or the user's Koda preference asks for less motion. */
export function useReducedMotion(): boolean {
  const preference = usePreferences((state) => state.reduceMotion);
  const system = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
  return preference || system;
}
