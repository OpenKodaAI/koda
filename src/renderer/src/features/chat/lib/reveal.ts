type Draw = (messageId: string) => boolean;
const draws = new Set<Draw>();

/** The transcript draws only what is near the view: `draw` brings the row of a message back. */
export function onReveal(draw: Draw): () => void {
  draws.add(draw);
  return () => void draws.delete(draw);
}

/** Longer than a smooth scroll, for a browser without `scrollend` and a place that is in view already. */
const SETTLED_MS = 1200;
let leave: (() => void) | undefined;

/**
 * Whether the transcript is on its way to a place that a person asked for. Until it is there nothing
 * may pull it back to the end.
 */
export const isLeading = (): boolean => leave !== undefined;

/**
 * Scrolls to the element. Rows are drawn on the way and can be higher than they were, so once the
 * scroll is over the element is brought into view again if it is not.
 */
function leadTo(element: Element, behavior: ScrollBehavior): void {
  leave?.();
  const end = () => {
    stop();
    element.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  };
  const timer = window.setTimeout(end, SETTLED_MS);
  const stop = () => {
    window.clearTimeout(timer);
    document.removeEventListener('scrollend', end, true);
    leave = undefined;
  };
  leave = stop;
  document.addEventListener('scrollend', end, true);
  element.scrollIntoView({ block: 'center', behavior });
}

const messageOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);

/** Draws a message that is far from the view or folded away. It is there in the next frames. */
function bringBack(id: string): boolean {
  if ([...draws].some((draw) => draw(id))) return true;
  const fold = document.querySelector<HTMLButtonElement>(
    `[data-folded-ids~="${CSS.escape(id)}"][aria-expanded="false"]`,
  );
  fold?.click();
  return fold !== null;
}

/** The whole card of a request, so that the question shows with its answers, when the view has room. */
function cardOf(answers: Element): Element {
  const card = answers.closest('[data-request-card]');
  const view = answers.closest('[data-radix-scroll-area-viewport]');
  return card && view && card.clientHeight <= view.clientHeight ? card : answers;
}

/** Frames until the message is drawn and its request with it. */
const FRAMES = 12;

/**
 * Leads to the request itself, so that it is in the middle of the view: the whole card, or its
 * answers when the card is higher than the view. `missing` is
 * called when the transcript shows none, such as a message of an earlier page.
 */
export function revealRequest(
  messageId: string | undefined,
  requestId: string,
  missing: () => void,
  reducedMotion = false,
): void {
  const find = () => document.querySelector(`[data-request="${CSS.escape(requestId)}"]`);
  const look = (frames: number) => {
    const element = find();
    if (element) leadTo(cardOf(element), 'auto');
    else if (frames > 0) requestAnimationFrame(() => look(frames - 1));
    else missing();
  };
  const drawn = find();
  if (drawn) leadTo(cardOf(drawn), reducedMotion ? 'auto' : 'smooth');
  // The message is not drawn, so there is no way to show between here and there: it jumps.
  else if (messageId !== undefined && (messageOf(messageId) || bringBack(messageId))) look(FRAMES);
  else missing();
}

/** Scrolls a transcript message into view and flashes it. */
export function revealMessage(messageId: string, reducedMotion = false): boolean {
  const element = messageOf(messageId);
  if (!element) {
    if (!bringBack(messageId)) return false;
    requestAnimationFrame(() => revealMessage(messageId, reducedMotion));
    return true;
  }
  leadTo(element, reducedMotion ? 'auto' : 'smooth');
  element.animate?.(
    [{ backgroundColor: 'var(--bg-selected)' }, { backgroundColor: 'transparent' }],
    { duration: reducedMotion ? 1 : 1400, easing: 'ease-out', delay: reducedMotion ? 0 : 250 },
  );
  return true;
}
