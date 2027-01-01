import { Dialog as RDialog } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';

/** What is under the body beside `cover`. The guards keep the focus of the cover inside the page. */
const beside = (cover: Element) =>
  [...document.body.children].filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      !child.contains(cover) &&
      !child.hasAttribute('data-radix-focus-guard'),
  );

/** Nothing else of the page can be read, focused or pressed until the returned function runs. */
function silence(cover: Element): () => void {
  const silent = new Set<HTMLElement>();
  const apply = () => {
    for (const child of beside(cover)) {
      if (child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      silent.add(child);
    }
  };
  apply();
  // A toast or a dialog can still come up beneath.
  const watch = new MutationObserver(apply);
  watch.observe(document.body, { childList: true });
  // A shortcut would work beneath, and Escape would close what is open there.
  const early = (event: KeyboardEvent) => {
    if (event.key === 'Escape') event.stopImmediatePropagation();
  };
  const late = (event: KeyboardEvent) => event.stopPropagation();
  window.addEventListener('keydown', early, true);
  document.addEventListener('keydown', late);
  return () => {
    watch.disconnect();
    window.removeEventListener('keydown', early, true);
    document.removeEventListener('keydown', late);
    for (const child of silent) child.removeAttribute('inert');
  };
}

/**
 * A screen over everything, open dialogs and toasts too. What is beneath stays mounted with its
 * state and comes back, with the focus, when this unmounts. Nothing closes it from outside.
 */
export function Cover({ children }: { children: ReactNode }) {
  const [before] = useState(() => document.activeElement);
  const [cover, setCover] = useState<HTMLElement | null>(null);
  useEffect(() => (cover ? silence(cover) : undefined), [cover]);
  return (
    <RDialog.Root open>
      <RDialog.Portal>
        <RDialog.Content
          ref={setCover}
          aria-describedby={undefined}
          className="fixed inset-0 z-80 outline-none"
          onInteractOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (before instanceof HTMLElement && before.isConnected) before.focus();
          }}
        >
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** Names the cover. */
export const CoverTitle = RDialog.Title;
