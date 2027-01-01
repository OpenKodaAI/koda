import type { PageAim, PageGuard } from './in-page-guard';

/**
 * What the code inside a page shares. It runs in the isolated world of a document: the page has the
 * same nodes there and none of the same JavaScript, so a changed prototype of the page is not in it.
 * Names in the markup are, because `<img name=activeElement>` answers for `document.activeElement` in
 * every world. So each reading goes through the prototype and never through the node itself.
 */

/** A node of the page. The Core has no types of a browser, so each reading names what it expects. */
export interface Dom {
  readonly nodeType: number;
}

export interface PageDom {
  doc: Dom;
  /** A property as the prototype of the node defines it. */
  get<T>(node: Dom, name: string): T | undefined;
  call<T>(node: Dom, name: string, ...args: unknown[]): T;
  /** Sets a property as the prototype of the node does, past an accessor of the page. */
  set(node: Dom, name: string, value: unknown): void;
  tag(el: Dom): string;
  type(el: Dom): string;
  attr(el: Dom, name: string): string | null;
  matches(el: Dom, selector: string): boolean;
  closest(el: Dom, selector: string): Dom | null;
  all(root: Dom, selector: string): Dom[];
  /** The element is in this document, and not in another one that it was moved to. */
  here(el: Dom): boolean;
  /** The element with the focus, also inside a component. An `iframe` stands for its document. */
  active(): Dom | null;
  /** The element whose action this is: the button around a picture, the field of a label. */
  near(el: Dom): Dom;
  /** The field of a label. Any other element stands for itself. */
  field(el: Dom): Dom;
  /** The element that takes the text for a reference, and its editor when it is a part of one. */
  entry(el: Dom): { field: Dom; editor: Dom | null };
  /** A field that shows what somebody typed. */
  isText(el: Dom): boolean;
  /** Whether nobody but the person should read the value. */
  isSecret(el: Dom): boolean;
  /** The element shows another document, or a plugin that takes every event for itself. */
  isFrame(el: Dom): boolean;
  /** The elements of the document and of every open component in it. */
  everywhere(selector: string): Dom[];
  /** Whether a text shows one of the values, also in groups. */
  finder(values: string[]): (text: string) => boolean;
  /** The elements whose text shows a value, each with its own text. `whole`: it has all of it. */
  showing(values: string[]): { el: Dom; text: string; whole: boolean }[];
}

/** What the isolated world of one document remembers. It ends with the document. */
export interface PageState {
  /** No other document has it, and the page cannot read it. */
  token: string;
  /**
   * Whether the listeners of Koda stand before each one of the page. They do when Koda was there at the
   * start of the document, until the page takes them away with `document.open()`.
   */
  first: boolean;
  /** What this document refuses and records for now (`in-page-guard.ts`). */
  guard: PageAim | null;
  guards: PageGuard | null;
  /** Until when the page hears nothing of a navigation that Koda begins. */
  quiet: number;
  drawn: { pictures: number };
  /** The part of an editor that Koda wrote into last, and the editor. */
  typed: { field: Dom; editor: Dom } | null;
  /** The fields that got a value of the vault, each with the name of its part. */
  filled: Map<Dom, string>;
  /** The values themselves, to cover what shows them. */
  known: string[];
}

export function pageState(first: boolean): PageState {
  const { crypto } = globalThis as unknown as {
    crypto: { getRandomValues(into: Uint32Array): Uint32Array };
  };
  return {
    token: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
    first,
    guard: null,
    guards: null,
    quiet: 0,
    drawn: { pictures: 0 },
    typed: null,
    filled: new Map(),
    known: [],
  };
}

export function pageDom(): PageDom {
  const { document: doc } = globalThis as unknown as { document: Dom };
  const get = <T>(node: Dom, name: string): T | undefined => {
    let from = Object.getPrototypeOf(node) as object | null;
    for (; from; from = Object.getPrototypeOf(from) as object | null) {
      const found = Object.getOwnPropertyDescriptor(from, name);
      if (found) return (found.get ? found.get.call(node) : found.value) as T;
    }
    return undefined;
  };
  const call = <T>(node: Dom, name: string, ...args: unknown[]): T => {
    const method = get<(...args: unknown[]) => T>(node, name);
    if (typeof method !== 'function') throw new TypeError('no such method');
    return method.apply(node, args);
  };
  const set = (node: Dom, name: string, value: unknown) => {
    let from = Object.getPrototypeOf(node) as object | null;
    for (; from; from = Object.getPrototypeOf(from) as object | null) {
      const setter = Object.getOwnPropertyDescriptor(from, name)?.set;
      if (setter) return setter.call(node, value);
    }
    throw new TypeError('no such property');
  };
  const tag = (el: Dom) => (get<string>(el, 'tagName') ?? '').toLowerCase();
  const attr = (el: Dom, name: string) =>
    el.nodeType === 1 ? call<string | null>(el, 'getAttribute', name) : null;
  const type = (el: Dom) =>
    /^(?:input|button)$/.test(tag(el)) ? (get<string>(el, 'type') ?? '').toLowerCase() : '';
  const active = () => {
    let el = get<Dom | null>(doc, 'activeElement') ?? null;
    for (;;) {
      const root: Dom | null | undefined = el && get<Dom | null>(el, 'shadowRoot');
      const inner: Dom | null | undefined = root && get<Dom | null>(root, 'activeElement');
      if (!inner) break;
      el = inner;
    }
    return el ?? get<Dom | null>(doc, 'body') ?? get<Dom | null>(doc, 'documentElement') ?? null;
  };
  const closest = (el: Dom, selector: string) => call<Dom | null>(el, 'closest', selector);
  const near = (el: Dom) =>
    closest(
      el,
      'button,a[href],input,select,textarea,summary,option,label,[role=button],[role=link],' +
        '[role=menuitem],[role=tab],[role=checkbox],[role=switch],[role=radio],[role=option],[onclick]',
    ) ?? el;
  const field = (el: Dom) => (tag(el) === 'label' ? get<Dom | null>(el, 'control') : null) ?? el;
  const edits = (el: Dom | null | undefined) =>
    el ? get<boolean>(el, 'isContentEditable') === true : false;
  const all = (root: Dom, selector: string) =>
    Array.from(call<ArrayLike<Dom>>(root, 'querySelectorAll', selector));
  const roots = (from: Dom): Dom[] => [
    from,
    ...all(from, '*').flatMap((el) => {
      const root = get<Dom | null>(el, 'shadowRoot');
      return root ? roots(root) : [];
    }),
  ];
  // The same as `value-text.ts` does in the Core: only letters and digits count.
  const small = (text: string) => text.toLowerCase();
  const words = (text: string) => small(text).replace(/[^\p{L}\p{N}]+/gu, '');
  const isLong = (value: string) => Array.from(words(value)).length >= 6;
  const finder = (values: string[]) => {
    const long = values.filter(isLong).map(words);
    const short = values.filter((value) => value !== '' && !isLong(value)).map(small);
    return (text: string) =>
      long.some((value) => words(text).includes(value)) ||
      short.some((value) =>
        value.length < 4
          ? small(text)
              .split(/[^\p{L}\p{N}]+/u)
              .includes(value)
          : small(text).includes(value),
      );
  };
  return {
    doc,
    get,
    call,
    set,
    tag,
    type,
    attr,
    matches: (el, selector) => call<boolean>(el, 'matches', selector),
    closest,
    all,
    here: (el) => get<boolean>(el, 'isConnected') === true && get(el, 'ownerDocument') === doc,
    active,
    near,
    field,
    entry(el) {
      const typed = edits(el) || tag(el) === 'textarea' ? el : field(near(el));
      if (!edits(typed)) return { field: typed, editor: null };
      let editor = typed;
      for (;;) {
        const around = get<Dom | null>(editor, 'parentElement');
        if (!around || !edits(around)) return { field: typed, editor };
        editor = around;
      }
    },
    isText: (el) =>
      tag(el) === 'textarea' ||
      (tag(el) === 'input' &&
        !/^(?:button|submit|reset|image|checkbox|radio|file|range|color|hidden)$/.test(type(el))),
    isFrame: (el) => /^(?:iframe|frame|object|embed|fencedframe|portal|webview)$/.test(tag(el)),
    isSecret: (el) =>
      type(el) === 'password' ||
      /(?:^|\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc)(?:\s|$)/i.test(
        attr(el, 'autocomplete') ?? '',
      ),
    everywhere: (selector) => roots(doc).flatMap((root) => all(root, selector)),
    finder,
    showing(values) {
      if (values.length === 0) return [];
      const shows = finder(values);
      return roots(doc).flatMap((root) => {
        const parts: { el: Dom; text: string; from: number; whole: boolean }[] = [];
        let read = '';
        const walker = call<Dom>(doc, 'createTreeWalker', root, 4);
        for (;;) {
          const node = call<Dom | null>(walker, 'nextNode');
          if (!node) break;
          const el = get<Dom | null>(node, 'parentElement') ?? get<Dom | null>(root, 'host');
          if (!el || /^(?:script|style|noscript|template|title|textarea)$/.test(tag(el))) continue;
          const text = get<string>(node, 'data') ?? '';
          parts.push({ el, text, from: read.length, whole: shows(text) });
          read += words(text);
        }
        // A value can stand in groups, each in an element of its own.
        const spans = values.filter(isLong).flatMap((value) => {
          const chars = words(value);
          const found: [number, number][] = [];
          for (let at = read.indexOf(chars); at >= 0; at = read.indexOf(chars, at + 1))
            found.push([at, at + chars.length]);
          return found;
        });
        return parts.filter(({ from, text, whole }) => {
          const to = from + words(text).length;
          if (to === from) return whole;
          return whole || spans.some(([start, end]) => from < end && to > start);
        });
      });
    },
  };
}
