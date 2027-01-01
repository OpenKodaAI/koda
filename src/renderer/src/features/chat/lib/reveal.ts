type Draw = (messageId: string) => boolean;
const draws = new Set<Draw>();

/** The transcript draws only what is near the view: `draw` brings the row of a message back. */
export function onReveal(draw: Draw): () => void {
  draws.add(draw);
  return () => void draws.delete(draw);
}

/** Scrolls a transcript message into view and flashes it. */
export function revealMessage(messageId: string, reducedMotion = false): boolean {
  const element = document.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(messageId)}"]`,
  );
  if (!element) {
    if ([...draws].some((draw) => draw(messageId))) {
      requestAnimationFrame(() => revealMessage(messageId, reducedMotion));
      return true;
    }
    const fold = document.querySelector<HTMLButtonElement>(
      `[data-folded-ids~="${CSS.escape(messageId)}"][aria-expanded="false"]`,
    );
    if (!fold) return false;
    fold.click();
    requestAnimationFrame(() => revealMessage(messageId, reducedMotion));
    return true;
  }
  element.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
  element.animate?.(
    [{ backgroundColor: 'var(--bg-selected)' }, { backgroundColor: 'transparent' }],
    { duration: reducedMotion ? 1 : 1400, easing: 'ease-out', delay: reducedMotion ? 0 : 250 },
  );
  return true;
}
