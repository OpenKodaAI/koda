import type { Dom, PageDom, PageState } from './in-page-dom';

/** Setting a value in a page. As in `in-page.ts`, the function stands alone and runs isolated. */

export type Written =
  | { done: true; characters: number }
  | {
      done: false;
      why: 'gone' | 'origin' | 'kind' | 'hidden' | 'frozen' | 'refused' | 'emptied' | 'restored';
    }
  /** The page has only a part of a secret. `left`: that part could not be taken back. */
  | { done: false; why: 'partial'; left: boolean };

/**
 * Sets the value of a field on the field itself (R5181). It uses no keyboard, so it does not matter
 * who has the focus: the value reaches this element of this document, or nothing. `field` is the
 * part of a vault entry, which the document remembers with the element. A secret goes in as a whole
 * or not at all: over a row of fields with one character each (R5223), or into this one.
 */
export function write(
  dom: PageDom,
  state: PageState,
  start: Dom,
  { text, origin, field }: { text: string; origin: string | null; field: string | null },
): Written {
  type No = Exclude<Written, { done: true }>;
  type Make = new (type: string, init: object) => Dom;
  const page = globalThis as unknown as {
    location: { origin: string };
    Event: Make;
    InputEvent: Make;
    KeyboardEvent: Make;
  };
  const { field: first } = dom.entry(start);
  // These hold a value of one form, so the browser empties or changes any other text.
  const isStrict = (el: Dom) =>
    /^(?:color|date|time|datetime-local|month|range|week)$/.test(dom.type(el));
  const isTyped = (el: Dom) =>
    dom.tag(el) === 'textarea' ||
    /^(?:text|email|number|password|search|tel|url)$/.test(dom.type(el));
  if (!isStrict(first) && !isTyped(first)) return { done: false, why: 'kind' };

  const refused = (el: Dom): No | null => {
    if (!dom.here(el)) return { done: false, why: 'gone' };
    if (origin !== null && page.location.origin !== origin) return { done: false, why: 'origin' };
    const box = dom.call<{ width: number; height: number }>(el, 'getBoundingClientRect');
    const seen = dom.call<boolean>(el, 'checkVisibility', { visibilityProperty: true });
    if (!seen || box.width === 0 || box.height === 0) return { done: false, why: 'hidden' };
    if (dom.matches(el, ':disabled,[readonly],[aria-disabled=true]'))
      return { done: false, why: 'frozen' };
    return null;
  };
  const valueOf = (el: Dom) => dom.get<string>(el, 'value') ?? '';
  const mostOf = (el: Dom) => dom.get<number>(el, 'maxLength') ?? -1;
  const tell = (el: Dom, event: Dom) => void dom.call(el, 'dispatchEvent', event);
  // For a page that only listens to keys. It names no key, because there was none.
  const key = (el: Dom, type: string) =>
    tell(
      el,
      new page.KeyboardEvent(type, {
        key: 'Unidentified',
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  const input = (el: Dom) =>
    tell(
      el,
      new page.InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertReplacementText',
      }),
    );
  const change = (el: Dom) => tell(el, new page.Event('change', { bubbles: true }));

  /** What was there before Koda wrote, for each field in the order of the writing. */
  const before = new Map<Dom, string>();
  const partial = (): No => {
    let left = false;
    for (const [el, old] of before) {
      if (valueOf(el) !== old) {
        dom.set(el, 'value', old);
        input(el);
        change(el);
      }
      left ||= valueOf(el) !== old && valueOf(el) !== '';
    }
    return { done: false, why: 'partial', left };
  };

  /** One field. Null when it holds `value` now. The code of the page runs at each event. */
  const put = (el: Dom, value: string): No | null => {
    const no = refused(el);
    if (no) return no;
    // A page expects it. Its own code runs now and can change the field.
    dom.call(el, 'focus');
    key(el, 'keydown');
    const now = refused(el);
    if (now) return now;
    const old = valueOf(el);
    if (field !== null) {
      // Before the value, so that nothing reads the one without the other.
      state.filled.set(el, field);
      if (!state.known.includes(text)) state.known = [...state.known, text];
    }
    dom.set(el, 'value', value);
    const got = valueOf(el);
    const bad = isStrict(el) ? got !== value.trim() : got === '' && value.trim() !== '';
    if (bad || (field !== null && got.length < value.trim().length)) {
      dom.set(el, 'value', old);
      return bad ? { done: false, why: 'refused' } : { done: false, why: 'partial', left: false };
    }
    before.set(el, old);
    input(el);
    key(el, 'keyup');
    change(el);
    return null;
  };

  const chars = Array.from(text);
  /** The fields after the first one, in the same form or in the smallest part that has them all. */
  const row = (): Dom[] | null => {
    if (mostOf(first) !== 1 || chars.length < 2) return null;
    const form = dom.get<Dom | null>(first, 'form') ?? null;
    let around = dom.get<Dom | null>(first, 'parentElement');
    for (; around; around = dom.get<Dom | null>(around, 'parentElement')) {
      const all = dom.all(around, 'input,textarea').filter((el) => isTyped(el) || isStrict(el));
      const rest = all.slice(all.indexOf(first));
      if (rest.length >= chars.length) {
        const ends = rest.findIndex(
          (el) => mostOf(el) !== 1 || (dom.get<Dom | null>(el, 'form') ?? null) !== form,
        );
        // More fields than characters are for something else.
        return (ends < 0 ? rest.length : ends) === chars.length
          ? rest.slice(0, chars.length)
          : null;
      }
    }
    return null;
  };

  if (field === 'totp' && mostOf(first) === 1) {
    const boxes = row();
    if (!boxes) return refused(first) ?? { done: false, why: 'partial', left: false };
    const no = refused(first);
    if (no) return no;
    if (boxes.some((el) => refused(el))) return { done: false, why: 'partial', left: false };
    for (const [at, el] of boxes.entries()) {
      const kept = boxes.slice(0, at).every((one, n) => valueOf(one) === chars[n]);
      const no = kept ? put(el, chars[at] ?? '') : partial();
      if (no) return before.size > 0 ? partial() : no;
    }
    return { done: true, characters: chars.length };
  }

  const most = isStrict(first) || dom.type(first) === 'number' ? -1 : mostOf(first);
  if (field !== null && most >= 0 && text.length > most)
    return refused(first) ?? { done: false, why: 'partial', left: false };
  const value = most < 0 ? text : text.slice(0, most);
  const no = put(first, value);
  if (no) return no;
  const { length } = valueOf(first);
  // A field for a telephone leaves out the spaces and signs. In a password each one counts.
  const signs = (from: string) =>
    field === 'password' ? from : from.replace(/[^\p{L}\p{N}]/gu, '');
  const whole = signs(valueOf(first)).length >= signs(value.trim()).length;
  if (whole || !dom.here(first)) return { done: true, characters: value.length };
  if (field === null) {
    // The code of the page ran at the events, and nothing of the text is left (R5231).
    if (length === 0) return { done: false, why: 'emptied' };
    if (valueOf(first) === before.get(first)) return { done: false, why: 'restored' };
    return { done: true, characters: length };
  }
  // A page can spread the value over a row by itself.
  const fields = dom.everywhere('input').filter((el) => isTyped(el));
  const spread = fields.slice(fields.indexOf(first)).map(valueOf).join('');
  if (length > 0 && spread.startsWith(value)) return { done: true, characters: value.length };
  return partial();
}
