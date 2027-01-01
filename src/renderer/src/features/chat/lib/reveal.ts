type Draw = (messageId: string) => boolean;
const draws = new Set<Draw>();

/** The transcript draws only what is near the view: `draw` brings the row of a message back. */
export function onReveal(draw: Draw): () => void {
  draws.add(draw);
  return () => void draws.delete(draw);
}

/** Frames until the message is drawn and its request with it. */
const FRAMES = 12;

/**
 * Leads to the request itself, so that its answers are in the middle of the view. `missing` is
 * called when the transcript shows none, such as a message of an earlier page.
 */
export function revealRequest(
  messageId: string | undefined,
  requestId: string,
  missing: () => void,
  reducedMotion = false,
): void {
  const look = (frames: number) => {
    const element = document.querySelector(`[data-request="${CSS.escape(requestId)}"]`);
    if (element)
      element.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
    else if (frames > 0) requestAnimationFrame(() => look(frames - 1));
    else missing();
  };
  if (document.querySelector(`[data-request="${CSS.escape(requestId)}"]`)) look(0);
  else if (messageId !== undefined && revealMessage(messageId, true)) look(FRAMES);
  else missing();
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
