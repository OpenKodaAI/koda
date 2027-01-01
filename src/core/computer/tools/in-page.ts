import type { Dom, PageDom, PageState } from './in-page-dom';

/**
 * What the Core reads of a page to judge an action. Each function gets its helpers as arguments and
 * stands alone, because the browser gets its text. It runs in the isolated world of the document
 * (`isolated.ts`), so the page can put any word on a button and cannot change what is read of it. The
 * frame and its address still never come from here.
 */

export interface ElementReading {
  /** The document that the element is in. Empty when it is in no document or in another one. */
  token: string;
  tag: string;
  type: string;
  texts: string[];
  /** The address that the element leads to by itself. */
  href: string | null;
  /** A click sends the form. Without it only Enter does. */
  submits: boolean;
  form: { action: string; method: string; button: string } | null;
  secret: boolean;
  /** It shows another document or a plugin. */
  frame: boolean;
  /** Text goes into it as typing, because it is no field. */
  editor: boolean;
  /** The document as a whole: nothing has the focus. */
  body: boolean;
}

export function readElement(
  dom: PageDom,
  state: PageState,
  start: Dom,
  { chars }: { chars: number },
): ElementReading {
  const { get, attr, tag: tagOf, type: typeOf } = dom;
  const clean = (text: string | null | undefined) =>
    (text ?? '').replace(/\s+/g, ' ').trim().slice(0, chars);
  const text = (el: Dom, name: 'innerText' | 'textContent' | 'value') => {
    const found = get<unknown>(el, name);
    return typeof found === 'string' ? found : null;
  };
  const list = (from: ArrayLike<Dom> | null | undefined) => Array.from(from ?? []);
  const near = dom.near(start);
  const el = dom.field(near);
  const tag = tagOf(el);
  const type = typeOf(el);
  const presses = /^(?:submit|image|button|reset)$/.test(type);
  const texts: string[] = [];
  const say = (raw: string | null | undefined) => {
    const shown = clean(raw);
    if (shown !== '' && !texts.includes(shown)) texts.push(shown);
  };
  for (const one of start === el ? [el] : [el, near, start]) {
    for (const id of (attr(one, 'aria-labelledby') ?? '').split(/\s+/)) {
      const other = id === '' ? null : dom.call<Dom | null>(dom.doc, 'getElementById', id);
      if (other) say(text(other, 'textContent'));
    }
    say(attr(one, 'aria-label'));
    for (const label of list(get<ArrayLike<Dom> | null>(one, 'labels')))
      say(text(label, 'innerText') ?? text(label, 'textContent'));
    if (tagOf(one) === 'input' && presses) say(text(one, 'value'));
    // What somebody typed is no name.
    const typed = dom.closest(one, '[contenteditable]:not([contenteditable=false])') !== null;
    if (!typed && !/^(?:input|textarea|select|body|html)$/.test(tagOf(one)))
      say(text(one, 'innerText'));
    say(attr(one, 'alt'));
    for (const picture of dom.all(one, 'img[alt],svg[aria-label],svg title'))
      say(attr(picture, 'alt') ?? attr(picture, 'aria-label') ?? text(picture, 'textContent'));
    say(attr(one, 'title'));
    say(attr(one, 'placeholder'));
  }
  const form = get<Dom | null>(el, 'form') ?? null;
  const submits = form !== null && (type === 'submit' || type === 'image');
  const sender = submits
    ? el
    : (list(form && get<ArrayLike<Dom>>(form, 'elements')).find((one) =>
        /^(?:submit|image)$/.test(typeOf(one)),
      ) ?? null);
  const full = (address: string | null) => {
    try {
      return new URL(address ?? '', get<string>(dom.doc, 'baseURI')).href;
    } catch {
      return '';
    }
  };
  const button = sender
    ? clean(
        attr(sender, 'aria-label') ??
          text(sender, tagOf(sender) === 'input' ? 'value' : 'innerText'),
      )
    : '';
  const attribute = (name: string) =>
    (sender && attr(sender, `form${name}`)) ?? (form && attr(form, name));
  const link = dom.closest(el, 'a[href]');
  return {
    token: dom.here(start) && dom.here(el) ? state.token : '',
    tag,
    type,
    texts: texts.slice(0, 12),
    href: link ? full(attr(link, 'href')) : null,
    submits,
    form: form
      ? {
          action: full(attribute('action')),
          method: clean(attribute('method')).toLowerCase(),
          button,
        }
      : null,
    secret: dom.isSecret(el),
    // The element itself, and not the button that it can be in.
    frame: dom.isFrame(start),
    editor: dom.entry(start).editor !== null,
    body: el === get(dom.doc, 'body') || tag === 'html',
  };
}

export const tokenOf = (_dom: PageDom, state: PageState) => ({ token: state.token });

/** The element that gets a key now. */
export const focusedElement = (dom: PageDom) => ({ nodes: [dom.active()] });

export const viewport = () => {
  const { innerWidth: width, innerHeight: height } = globalThis as unknown as {
    innerWidth: number;
    innerHeight: number;
  };
  return { width, height };
};

/**
 * Whether the middle of the element, where the pointer goes, belongs to another document now: a frame
 * or a plugin that lies there, also inside a component. An element without a place answers yes.
 */
export function landing(dom: PageDom, _state: PageState, el: Dom) {
  const { innerWidth: width, innerHeight: height } = globalThis as unknown as {
    innerWidth: number;
    innerHeight: number;
  };
  const rects = Array.from(
    dom.call<ArrayLike<{ left: number; top: number; right: number; bottom: number }>>(
      el,
      'getClientRects',
    ),
    ({ left, top, right, bottom }) => ({
      left: Math.max(0, left),
      top: Math.max(0, top),
      right: Math.min(width, right),
      bottom: Math.min(height, bottom),
    }),
  );
  const box = rects.find(({ left, top, right, bottom }) => right > left && bottom > top);
  if (!box) return { foreign: true };
  let at: Dom | null = null;
  for (
    let root: Dom | null | undefined = dom.doc;
    root;
    root = dom.get<Dom | null>(at, 'shadowRoot')
  ) {
    const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
    const inner: Dom | null = dom.call<Dom | null>(root, 'elementFromPoint', x, y);
    if (!inner || inner === at) break;
    at = inner;
  }
  return { foreign: at === null || dom.isFrame(at) };
}

/** The texts of the options with these values or names. A choice can start an action. */
export function optionTexts(
  dom: PageDom,
  _state: PageState,
  el: Dom,
  { values }: { values: string[] },
) {
  const texts = dom
    .all(el, 'option')
    .map((option) => [
      (dom.get<string | null>(option, 'textContent') ?? '').trim(),
      dom.get<string>(option, 'value') ?? '',
    ])
    .filter((both) => both.some((text) => values.includes(text)))
    .flat();
  return { texts };
}

/** Whether the list still has each of these options, now that the code of the page ran. */
export function chosen(
  dom: PageDom,
  _state: PageState,
  el: Dom,
  { values }: { values: string[] },
): { kept: boolean } {
  // The page replaced the list, so nobody can say what it has.
  if (!dom.here(el)) return { kept: true };
  const now = dom
    .all(el, 'option')
    .filter((option) => dom.get<boolean>(option, 'selected') === true)
    .flatMap((option) => [
      (dom.get<string>(option, 'label') ?? '').trim(),
      (dom.get<string | null>(option, 'textContent') ?? '').trim().replace(/\s+/g, ' '),
      dom.get<string>(option, 'value') ?? '',
    ]);
  const wanted = dom.get<boolean>(el, 'multiple') === true ? values : values.slice(0, 1);
  return { kept: wanted.every((value) => now.includes(value.trim().replace(/\s+/g, ' '))) };
}

/** The markup of a part without what a person does not read and without what somebody typed. */
export function readableHtml(
  dom: PageDom,
  _state: PageState,
  root: Dom,
  { max }: { max: number },
): { html: string; cut: boolean } {
  const el =
    root.nodeType === 9
      ? (dom.get<Dom | null>(root, 'body') ?? dom.get<Dom | null>(root, 'documentElement'))
      : root;
  if (!el) return { html: '', cut: false };
  const copy = dom.call<Dom>(el, 'cloneNode', true);
  const drop =
    'script,style,noscript,template,iframe,object,embed,svg,canvas,input,textarea,select,[hidden],[aria-hidden=true]';
  for (const part of dom.all(copy, drop)) dom.call(part, 'remove');
  const html = dom.get<string>(copy, 'outerHTML') ?? '';
  return { html: html.slice(0, max), cut: html.length > max };
}
