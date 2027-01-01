import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Holds a form while its command is on the way, for forms that close when it succeeds: a word typed
 * after that would be in neither what was sent nor what is left. When the command was refused the
 * focus goes back to the field that had it.
 */
export function useHold<T extends HTMLElement>(held: boolean): RefObject<T | null> {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!held || !element) return;
    const active = document.activeElement;
    const field = active instanceof HTMLElement && element.contains(active) ? active : null;
    element.setAttribute('inert', '');
    return () => {
      element.removeAttribute('inert');
      const now = document.activeElement;
      if (field?.isConnected && (now === null || now === document.body)) field.focus();
    };
  }, [held]);
  return ref;
}
