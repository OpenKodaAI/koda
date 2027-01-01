import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** The three places of the one bar that a narrow window has. Null until the bar is there. */
export interface PageBarSlots {
  lead: HTMLElement | null;
  title: HTMLElement | null;
  actions: HTMLElement | null;
}

const PageBarContext = createContext<PageBarSlots | null>(null);

/** Given by the shell of a narrow window. Without it a page draws its own header. */
export const PageBarProvider = PageBarContext.Provider;

/** The bar of the window, when the page puts its name and its buttons there. */
export const usePageBar = (): PageBarSlots | null => useContext(PageBarContext);

export interface InPageBarProps {
  /** An arrow that leads somewhere of its own, in place of the one of the shell. */
  lead?: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
}

/** Puts the name and the buttons of a page into the bar of a narrow window. */
export function InPageBar({ lead, title, actions }: InPageBarProps) {
  const bar = usePageBar();
  if (!bar) return null;
  return (
    <>
      {lead && bar.lead ? createPortal(lead, bar.lead) : null}
      {title && bar.title ? createPortal(title, bar.title) : null}
      {actions && bar.actions ? createPortal(actions, bar.actions) : null}
    </>
  );
}
