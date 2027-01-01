import { Buffer } from 'node:buffer';
import type { ElementHandle, Frame, Locator, Page, Selectors } from 'playwright-core';
import type * as z from 'zod';
import { KodaError } from '../../kernel';
import { pageFailed } from '../browser/errors';
import { pageError } from './explain';
import {
  chosen,
  focusedElement,
  landing,
  optionTexts,
  readableHtml,
  readElement,
  tokenOf,
  viewport,
} from './in-page';
import { focus, follow, holding, insert } from './in-page-act';
import { pageDom, pageState, type Dom, type PageDom, type PageState } from './in-page-dom';
import { draws, guard, pageGuard, quiet, unguard, type PageGuard } from './in-page-guard';
import { covered, readField, readValues } from './in-page-secret';
import { write } from './in-page-write';

/**
 * How the Core asks a document something (L23 §5.1). `evaluate` of the library runs beside the code of
 * the page, which can then answer in its place. A selector engine that is registered as a content
 * script runs in the isolated world of the document, so each question here is a selector: its engine
 * does the work and gives back a new element with the answer as text, which no page ever holds.
 */
type Ask = (
  dom: PageDom,
  state: PageState,
  root: Dom,
  input: never,
) => { nodes: (Dom | null)[] } | object;

const ASKS = {
  read: readElement,
  token: tokenOf,
  focused: focusedElement,
  field: readField,
  values: readValues,
  covered,
  landing,
  viewport,
  options: optionTexts,
  chosen,
  html: readableHtml,
  follow,
  write,
  focus,
  insert,
  holding,
  guard,
  unguard,
  quiet,
  draws,
} satisfies Record<string, Ask>;
type Name = keyof typeof ASKS;

const ENGINE = 'koda';

/** How a document tells the Core that an event came. Only the isolated world has it. */
export const SAY = 'kodaSay';

interface World {
  dom: PageDom;
  state: PageState;
}

/**
 * What Koda has in one document. It is made at the start of the document, before any script of the page
 * (`documentStart`), or else at the first question.
 */
function world(
  makeDom: () => PageDom,
  makeState: (first: boolean) => PageState,
  makeGuard: (...args: Parameters<typeof pageGuard>) => PageGuard,
  say: string,
  first: boolean,
): World {
  const page = globalThis as unknown as Record<string, unknown> & { document: Dom; koda?: World };
  // `<div id=koda>` answers for the name in every world, so only a property of Koda counts.
  const kept = Object.hasOwn(page, 'koda') ? page.koda : undefined;
  // A window can live on with another document in it.
  if (kept?.dom.doc === page.document) return kept;
  const [dom, state] = [makeDom(), makeState(first)];
  state.guards = makeGuard(dom, state, (id, what) => {
    const tell = page[say];
    if (typeof tell === 'function') (tell as (text: string) => void)(JSON.stringify({ id, what }));
  });
  return (page.koda = { dom, state });
}

/** Runs in the page. `root` is the document, or the element that the question is about. */
function engine(
  here: () => World,
  asks: Record<string, (dom: PageDom, state: PageState, root: Dom, input: unknown) => object>,
) {
  const page = globalThis as unknown as {
    atob(text: string): string;
    TextDecoder: new () => { decode(bytes: Uint8Array): string };
  };
  const queryAll = (root: Dom, body: string): (Dom | null)[] => {
    const bytes = Uint8Array.from(page.atob(body), (char) => char.charCodeAt(0));
    const { name, input } = JSON.parse(new page.TextDecoder().decode(bytes)) as {
      name: string;
      input: unknown;
    };
    const { dom, state } = here();
    const answer = asks[name]?.(dom, state, root, input) ?? {};
    if ('nodes' in answer) return (answer.nodes as (Dom | null)[]).filter((node) => node !== null);
    const note = dom.call<Dom>(dom.doc, 'createElement', 'div');
    dom.call(note, 'append', JSON.stringify(answer));
    return [note];
  };
  return { queryAll, query: (root: Dom, body: string) => queryAll(root, body)[0] ?? null };
}

const worldAt = (first: boolean) =>
  `(${String(world)})(${String(pageDom)}, ${String(pageState)}, ${String(pageGuard)}, ${JSON.stringify(SAY)}, ${String(first)})`;

/** Runs in each new document in the isolated world, before the page (`document-start.ts`). */
export const documentStart = () => `void ${worldAt(true)}`;

const source = () => {
  const asks = Object.entries(ASKS).map(([name, ask]) => `${name}: (${String(ask)})`);
  return `(${String(engine)})(() => ${worldAt(false)}, { ${asks.join(', ')} })`;
};

/** Once for each copy of the library in this process. */
export async function registerIsolated(selectors: Selectors): Promise<void> {
  await selectors.register(ENGINE, source(), { contentScript: true }).catch((error: unknown) => {
    if (!(error instanceof Error) || !/already registered/.test(error.message)) throw error;
  });
}

const question = (name: Name, input: object) =>
  `${ENGINE}=${Buffer.from(JSON.stringify({ name, input })).toString('base64')}`;

const parsed = <T>(schema: z.ZodType<T>, text: string | null): T => {
  const answer = schema.safeParse(JSON.parse(text ?? 'null'));
  if (!answer.success) throw pageFailed('unknown');
  return answer.data;
};

/** A frame of another process that goes ends like a page. A page that goes ends the whole action. */
function lost(error: unknown): KodaError {
  const known = pageError(error);
  return known.messageRef.params?.['reason'] === 'aborted'
    ? new KodaError('browser.stale_ref')
    : known;
}

/** Asks about one element. The document of the element answers, or nobody does. */
export async function askElement<T>(
  handle: ElementHandle<unknown>,
  name: Name,
  schema: z.ZodType<T>,
  input: object = {},
): Promise<T> {
  // An error of the library can repeat the question, so only its kind goes on.
  try {
    const note = await handle.$(question(name, input));
    const text = await note?.textContent();
    void note?.dispose().catch(() => undefined);
    return parsed(schema, text ?? null);
  } catch (error) {
    throw lost(error);
  }
}

/** Asks the document that a frame shows now. */
export async function askFrame<T>(
  frame: Frame,
  name: Name,
  schema: z.ZodType<T>,
  options: { input?: object; timeout: number },
): Promise<T> {
  return askAt(frame.locator(question(name, options.input ?? {})), schema, options.timeout);
}

/** Asks about the element of a reference of the browser, such as `f1e12`. */
export const askRef = <T>(
  page: Page,
  ref: string,
  name: Name,
  schema: z.ZodType<T>,
  timeout: number,
): Promise<T> => askAt(page.locator(`aria-ref=${ref} >> ${question(name, {})}`), schema, timeout);

async function askAt<T>(at: Locator, schema: z.ZodType<T>, timeout: number): Promise<T> {
  try {
    return parsed(schema, await at.textContent({ timeout }));
  } catch (error) {
    throw lost(error);
  }
}

/** What a picture of this frame has to cover. The selector says nothing about the values. */
export const coveredIn = (frame: Frame): Locator => frame.locator(question('covered', {}));

/** The element that has the focus in the document of a frame. */
export async function focusedIn(
  frame: Frame,
  timeout: number,
): Promise<ElementHandle<unknown> | null> {
  try {
    return await frame.locator(question('focused', {})).elementHandle({ timeout });
  } catch (error) {
    throw lost(error);
  }
}
