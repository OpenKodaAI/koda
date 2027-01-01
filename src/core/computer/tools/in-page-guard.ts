import type { Dom, PageDom, PageState } from './in-page-dom';

/**
 * While Koda clicks or types, a document refuses what was not meant for it (R5182), and the document
 * that was judged records what reached its element (R5229). The page can move the focus or show another
 * frame between the last look and the event, and only the document that gets the event knows. It runs
 * in the isolated world, where no page can take the listener away or read what it records.
 */

interface PageEvent {
  type: string;
  isTrusted: boolean;
  defaultPrevented: boolean;
  composedPath(): Dom[];
  preventDefault(): void;
  stopImmediatePropagation(): void;
}
type Listen = (type: string, listener: (event: PageEvent) => void, options: object) => void;

/** What one action of Koda means for one document. */
export interface PageAim {
  /** The number of the action. */
  id: number;
  until: number;
  /** Null: this document was not judged, so nothing is for it. */
  aim: 'keys' | 'pointer' | null;
  only: Dom[];
  /** An event came that was not meant for it. */
  refused: boolean;
  /** The first event that reached the element: the key or the pointer went down there. */
  down: PageEvent | null;
  /** The character of the key came to this document too. */
  press: boolean;
}

/** What stays in the document between two actions. */
export interface PageGuard {
  /** Listens again when the page took the listeners away. */
  arm(): void;
  /** Whether it still listens. */
  whole(): boolean;
}

/** Listens from the start of the document to its end. `say` tells the Core and nobody else. */
export function pageGuard(
  dom: PageDom,
  state: PageState,
  say: (id: number, what: string) => void,
): PageGuard {
  const page = globalThis as unknown as {
    performance: { now(): number };
    addEventListener: Listen;
    dispatchEvent(event: object): void;
    Event: new (type: string) => object;
    MutationObserver: new (work: () => void) => { observe(node: Dom, options: object): void };
    navigation?: { addEventListener: Listen };
  };
  const KEYS = ['keydown', 'keypress', 'keyup', 'beforeinput'];
  const POINTER = [
    ...['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend'],
    ...['click', 'auxclick', 'dblclick', 'contextmenu'],
  ];
  const refuse = (event: PageEvent) => {
    const { guard: now } = state;
    // It ends by itself, so a document that was not told of the end is not deaf for ever.
    if (!now || !event.isTrusted || page.performance.now() > now.until) return;
    const { type } = event;
    const path = event.composedPath();
    if (now.aim === 'pointer') {
      if (type !== 'pointerdown' || !path.some((one) => now.only.includes(one))) return;
      now.down = event;
      return say(now.id, 'down');
    }
    if (now.aim === 'keys') {
      if (POINTER.includes(type)) return;
      const [judged, takes] = now.only;
      const inside = path[0] === judged || (takes !== undefined && path.includes(takes));
      if (type === 'keydown' && inside) {
        now.down = event;
        say(now.id, 'down');
      }
      // The page can move the focus itself when it gets the key. The rest goes nowhere then.
      if (type === 'keypress' && now.down) {
        now.press = true;
        say(now.id, 'press');
      }
      if (inside) return;
    }
    // The end of a key that began where it should says nothing about the action.
    if (
      !now.down &&
      /^(?:pointerdown|mousedown|touchstart|keydown|keypress|beforeinput)$/.test(type)
    )
      now.refused = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const hush = (event: PageEvent) => {
    if (page.performance.now() <= state.quiet) event.stopImmediatePropagation();
  };
  // Nobody else knows this name, so only the listener below hears the question.
  const question = `koda-${state.token}`;
  let heard = false;
  const hear = () => void (heard = true);
  // The same listener counts once, however often it is added.
  const listen = () => {
    for (const type of [...KEYS, ...POINTER])
      page.addEventListener(type, refuse, { capture: true, passive: false });
    page.addEventListener('beforeunload', hush, { capture: true });
    page.navigation?.addEventListener('navigate', hush, {});
    page.addEventListener(question, hear, { capture: true });
  };
  const guard: PageGuard = {
    arm() {
      if (guard.whole()) return;
      // The page can have its own listeners by now, and they come first.
      state.first = false;
      listen();
    },
    whole() {
      heard = false;
      page.dispatchEvent(new page.Event(question));
      return heard;
    },
  };
  listen();
  // `document.open()` takes the listeners of the window and the nodes of the document. This one stays,
  // and it runs before the next event can come.
  new page.MutationObserver(() => guard.arm()).observe(dom.doc, { childList: true });
  return guard;
}

/**
 * With an element as `root`, the keyboard reaches this one and no other, and the document records what
 * comes. With a document, nothing is for it.
 */
export function guard(
  dom: PageDom,
  state: PageState,
  root: Dom,
  { ms, id = 0, aim = 'keys' }: { ms: number; id?: number; aim?: 'keys' | 'pointer' },
) {
  const { performance } = globalThis as unknown as { performance: { now(): number } };
  const judged = root.nodeType !== 9;
  const only: Dom[] = [];
  if (judged && aim === 'keys') {
    // A key in an editor can belong to a part of it, and that of a label to its field.
    const { field, editor } = dom.entry(root);
    only.push(root, ...(editor ? [editor] : field === root ? [] : [field]));
  }
  // The library clicks the button around a picture, and a label stands for its field.
  if (judged && aim === 'pointer') only.push(root, dom.near(root), dom.field(dom.near(root)));
  state.guard = {
    id,
    until: performance.now() + ms,
    aim: judged ? aim : null,
    only,
    refused: false,
    down: null,
    press: false,
  };
  state.guards?.arm();
  return { armed: true };
}

/**
 * The end of an action. `caught`: something came that was not meant for this document, or something can
 * have come unseen, because the listeners of the page were first. `refused`: it came and nobody got it.
 */
export function unguard(dom: PageDom, state: PageState) {
  const { guard: now, guards } = state;
  const whole = guards?.whole() === true;
  guards?.arm();
  const unseen = !whole || (!state.first && dom.call<boolean>(dom.doc, 'hasFocus'));
  state.guard = null;
  return {
    id: now?.id ?? null,
    caught: now !== null && (now.refused || unseen),
    refused: now !== null && now.refused && whole && state.first,
    down: now !== null && now.down !== null,
    press: now !== null && (now.press || now.down?.defaultPrevented === true),
  };
}

/** The page hears nothing of a navigation for `ms`. `first`: none of its listeners came before. */
export function quiet(_dom: PageDom, state: PageState, _root: Dom, { ms }: { ms: number }) {
  const { performance } = globalThis as unknown as { performance: { now(): number } };
  state.guards?.arm();
  state.quiet = ms === 0 ? 0 : performance.now() + ms;
  return { first: state.first };
}

/** Counts the pictures that the page draws from here on. A page that nobody sees draws none. */
export function draws(_dom: PageDom, state: PageState, _root: Dom, { begin }: { begin: boolean }) {
  const { requestAnimationFrame: next } = globalThis as unknown as {
    requestAnimationFrame(work: () => void): void;
  };
  if (begin) {
    const count = (state.drawn = { pictures: 0 });
    const more = () => {
      count.pictures += 1;
      if (count.pictures < 3) next(more);
    };
    next(more);
  }
  return { pictures: state.drawn.pictures };
}
