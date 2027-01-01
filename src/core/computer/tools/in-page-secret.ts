import type { Dom, PageDom, PageState } from './in-page-dom';

/**
 * What a document shows of the values that Koda or the person typed (L23 §5.9, R5183). As in
 * `in-page.ts`, each function stands alone and runs isolated. The document remembers which field got
 * which value, so it can answer for the element, whatever the field holds by now.
 */

/** What stands in the place of the value of a field, or null when everybody may read it. */
export const readField = (dom: PageDom, state: PageState, el: Dom) => {
  const got = state.filled.get(el);
  if (got !== undefined) return { hide: `filled:${got}` };
  const { field, editor } = dom.entry(el);
  const typed = (field === el && dom.isText(el)) || editor !== null;
  return { hide: dom.isSecret(el) || (state.filled.size > 0 && typed) ? 'hidden' : null };
};

/**
 * The values that no text of the page may repeat, and the parts of them that stand alone. `known` are
 * the values that this document got, or one before it of the same site.
 */
export function readValues(
  dom: PageDom,
  state: PageState,
  _root: Dom,
  { known }: { known: string[] | null },
) {
  if (known) state.known = known;
  const fields = dom.everywhere(state.filled.size > 0 ? 'input,textarea' : 'input');
  return {
    fields: fields
      .filter((el) => dom.isText(el))
      .map((el) => {
        const got = state.filled.get(el);
        const hide = got !== undefined ? `filled:${got}` : 'hidden';
        const value = dom.get<string>(el, 'value') ?? '';
        return { hide, value, open: state.filled.size === 0 && !dom.isSecret(el) };
      })
      .filter(({ value, open }) => value !== '' && !open)
      .map(({ hide, value }) => ({ hide, value: value.slice(0, 10_000) })),
    pieces: dom
      .showing(state.known)
      .filter(({ whole }) => !whole)
      .map(({ text }) => text)
      .slice(0, 1_000),
  };
}

/** What a picture has to cover: every text field beside a filled one, and whatever shows a value. */
export function covered(dom: PageDom, state: PageState): { nodes: Dom[] } {
  const inputs = dom.everywhere('input,textarea');
  const shows = dom.finder(state.known);
  const fields = inputs.filter((el) => {
    if (state.filled.size > 0 && dom.isText(el)) return true;
    return /^(?:hidden|file|checkbox|radio)$/.test(dom.type(el))
      ? false
      : shows(dom.get<string>(el, 'value') ?? '') || shows(dom.attr(el, 'placeholder') ?? '');
  });
  const texts = dom.showing(state.known).map(({ el }) => {
    // An option has no place of its own while its list is closed.
    return dom.closest(el, 'select') ?? el;
  });
  return { nodes: [...new Set([...fields, ...texts])] };
}
