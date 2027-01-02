import { useEffect, useRef, type RefObject } from 'react';
import type { ServiceItem } from '@/domain';
import type { ItemActions } from './use-item-actions';

export interface FocusBack {
  /** The button of the menu, which is gone when nothing is left to do. */
  menu: RefObject<HTMLButtonElement | null>;
  /** The words about what happened. */
  notes: RefObject<HTMLDivElement | null>;
}

/** True where the focus is nowhere, or in a dialog that closes. */
function lost(notes: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  const dialog = active.closest('[role="dialog"], [role="alertdialog"]');
  return dialog !== null && !dialog.contains(notes);
}

/**
 * An action takes away what had the focus: the field, the question or the menu itself. The person
 * then goes on from the same item, and not from the top of the page.
 */
export function useFocusBack(item: ServiceItem, { pending, asking }: ItemActions): FocusBack {
  const menu = useRef<HTMLButtonElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  const acted = useRef(false);
  const busy = pending !== undefined || asking !== undefined;
  const doneAt = item.done?.at;
  useEffect(() => {
    if (busy) acted.current = true;
    else if (acted.current && lost(notes.current))
      (menu.current ?? notes.current)?.focus({ preventScroll: true });
  }, [busy, doneAt]);
  return { menu, notes };
}
