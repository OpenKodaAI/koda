import type { Dom, PageDom, PageState } from './in-page-dom';

/** What the Core does in a page. As in `in-page.ts`, each function stands alone and runs isolated. */

/** Whether the keyboard reaches this element. `take` gives it the focus first. */
export function focus(
  dom: PageDom,
  _state: PageState,
  start: Dom,
  { take }: { take: boolean },
): { holds: boolean } {
  const { field, editor } = dom.entry(start);
  const el = take ? (editor ?? field) : start;
  if (take && dom.active() !== el) dom.call(el, 'focus');
  return { holds: dom.here(el) && dom.call<boolean>(dom.doc, 'hasFocus') && dom.active() === el };
}

export type Inserted = { done: true; before: string } | { done: false; why: 'gone' | 'refused' };

/**
 * Puts text into an editor, in the place of what is there (R5220). An event of the keyboard goes to
 * whoever has the focus of the page, and a frame that takes it reads the text before any guard. This
 * goes to this document alone. An editor that draws by itself takes the text from `beforeinput`.
 */
export function insert(
  dom: PageDom,
  state: PageState,
  start: Dom,
  { text }: { text: string },
): Inserted {
  type Make = new (type: string, init: object) => Dom;
  const page = globalThis as unknown as {
    getSelection(): Dom | null;
    InputEvent: Make;
    KeyboardEvent: Make;
  };
  const { field, editor } = dom.entry(start);
  const el = editor ?? field;
  state.typed = { field, editor: el };
  if (dom.active() !== el) dom.call(el, 'focus');
  if (!dom.here(el) || !dom.here(field) || dom.active() !== el) return { done: false, why: 'gone' };
  const key = (type: string) =>
    dom.call(
      el,
      'dispatchEvent',
      new page.KeyboardEvent(type, { key: 'Unidentified', bubbles: true, composed: true }),
    );
  const before = dom.get<string | null>(field, 'textContent') ?? '';
  key('keydown');
  const range = dom.call<Dom>(dom.doc, 'createRange');
  dom.call(range, 'selectNodeContents', field);
  const selection = page.getSelection();
  if (!selection) return { done: false, why: 'refused' };
  dom.call(selection, 'removeAllRanges');
  dom.call(selection, 'addRange', range);
  const inputType = text === '' ? 'deleteContentBackward' : 'insertText';
  const open = dom.call<boolean>(
    el,
    'dispatchEvent',
    new page.InputEvent('beforeinput', {
      bubbles: true,
      composed: true,
      cancelable: true,
      inputType,
      data: text === '' ? null : text,
    }),
  );
  let done = true;
  if (open) {
    // The code of the page ran at the events. The command goes where the selection is now.
    const at = dom.get<Dom | null>(selection, 'anchorNode');
    // Of a selection in a component, the document only shows the element around it.
    const inside =
      dom.call<Dom>(el, 'getRootNode') !== dom.doc || (at && dom.call<boolean>(el, 'contains', at));
    if (!dom.here(el) || dom.active() !== el || !inside) return { done: false, why: 'gone' };
    const command = text === '' ? 'delete' : 'insertText';
    done = dom.call<boolean>(dom.doc, 'execCommand', command, false, text);
  }
  key('keyup');
  // An empty editor has nothing to delete.
  return done || text === '' ? { done: true, before } : { done: false, why: 'refused' };
}

/**
 * What the part of the editor holds now that the text went into, without what nobody can edit (R5231).
 * `part`: the editor drew that part again, so this is all of the editor. Null: the editor is gone.
 */
export function holding(
  dom: PageDom,
  { typed }: PageState,
): { text: string | null; part: boolean } {
  if (!typed || !dom.here(typed.editor)) return { text: null, part: false };
  const part = !dom.here(typed.field);
  const from = part ? typed.editor : typed.field;
  const read = (node: Dom): string => {
    if (node.nodeType === 3) return dom.get<string>(node, 'data') ?? '';
    if (node !== from && dom.attr(node, 'contenteditable') === 'false') return '';
    return Array.from(dom.get<ArrayLike<Dom>>(node, 'childNodes') ?? [], read).join('');
  };
  return { text: read(from), part };
}

/**
 * Outside the document, so no script of the page sees the click. `<base target>` of the page would send
 * the address to another tab or frame, so the link says that it stays (R5230). The site is told of the
 * page as by a click on the link itself.
 */
export function follow(dom: PageDom, _state: PageState, start: Dom, { href }: { href: string }) {
  const from = dom.closest(start, 'a[href]');
  const link = dom.call<Dom>(dom.doc, 'createElement', 'a');
  const set = (name: string, value: string) => void dom.call(link, 'setAttribute', name, value);
  set('href', href);
  set('download', '');
  set('target', '_self');
  const policy = from && dom.attr(from, 'referrerpolicy');
  if (policy) set('referrerpolicy', policy);
  if (/(?:^|\s)noreferrer(?:\s|$)/i.test((from && dom.attr(from, 'rel')) ?? ''))
    set('rel', 'noreferrer');
  dom.call(link, 'click');
  return { done: true };
}
