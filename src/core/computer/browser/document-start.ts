import type { CDPSession, Frame, Page } from 'playwright-core';
import * as z from 'zod';
import { documentStart, SAY } from '../tools/isolated';
import { pageFailed } from './errors';

/**
 * Koda is in each document of a page before the page is (R5229): the script of `isolated.ts` runs in the
 * isolated world at the start of each new document, so no listener of a page comes before its own. The
 * documents tell the Core here what reached them, and that word outlives a document that goes away.
 *
 * A frame of another site has a process and a session of its own. Koda gets the session after the first
 * document of the frame began, so it is late for that one (`PageState.first`).
 */
export interface PageDocuments {
  /** From here on Koda is first in each new document of the page. */
  readonly ready: Promise<void>;
  /** What the documents said about one action. */
  heard(id: number): ReadonlySet<string>;
  /** The page asked for another document. It ends when that one is there, or when none comes. */
  leaving(): Promise<void> | null;
  /** Downloads and windows that begin in a frame. `root` is the frame with the session. */
  onBegin(listener: (begin: Begin) => void): () => void;
}

export type Begin =
  { root: Frame; kind: 'window' } | { root: Frame; kind: 'download'; frameId: string; url: string };

/** The library gives its isolated world this name, and the random part is one for each page. */
const WORLD = /^__playwright_utility_world_/;
const World = z.object({ context: z.object({ name: z.string().regex(WORLD) }) });
const Said = z.object({ name: z.literal(SAY), payload: z.string().max(200) });
const Word = z.object({ id: z.int(), what: z.enum(['down', 'press']) });
const Download = z.object({ frameId: z.string(), url: z.string() });

const Tree = z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) });
const Asked = z.object({ frameId: z.string(), disposition: z.literal('currentTab') });
const Came = z.object({ frame: z.object({ id: z.string() }) });
const Ended = z.object({ frameId: z.string() });

/** The words about older actions are gone. */
const KEPT = 20;

const pages = new WeakMap<Page, PageDocuments>();
export const documentsOf = (page: Page): PageDocuments | undefined => pages.get(page);

function wordOf(event: unknown) {
  const said = Said.safeParse(event);
  if (!said.success) return null;
  try {
    return Word.safeParse(JSON.parse(said.data.payload)).data ?? null;
  } catch {
    return null;
  }
}

export function watchDocuments(page: Page, session: () => Promise<CDPSession>): PageDocuments {
  const words = new Map<number, Set<string>>();
  const listeners = new Set<(begin: Begin) => void>();
  const roots = new Map<Frame, CDPSession | null>();
  let world: string | undefined;

  async function attach(root: Frame, cdp: CDPSession) {
    const begins = (begin: Begin) => {
      for (const listener of listeners) listener(begin);
    };
    cdp.on('Runtime.executionContextCreated', (event: unknown) => {
      world ??= World.safeParse(event).data?.context.name;
    });
    cdp.on('Runtime.bindingCalled', (event: unknown) => {
      const word = wordOf(event);
      if (!word) return;
      words.set(word.id, (words.get(word.id) ?? new Set()).add(word.what));
      const [oldest] = words.keys();
      if (words.size > KEPT && oldest !== undefined) words.delete(oldest);
    });
    cdp.on('Page.windowOpen', () => begins({ root, kind: 'window' }));
    cdp.on('Page.downloadWillBegin', (event: unknown) => {
      const { data } = Download.safeParse(event);
      if (data) begins({ root, kind: 'download', ...data });
    });
    await cdp.send('Page.enable');
    // The browser names the worlds that exist before it answers.
    await cdp.send('Runtime.enable');
    if (world === undefined) throw pageFailed('launch');
    await cdp.send('Runtime.addBinding', { name: SAY, executionContextName: world });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: documentStart(),
      worldName: world,
    });
  }

  let leaves: { done: Promise<void>; end(): void } | null = null;
  /** The browser tells of this before it answers the next question, so nobody has to guess (R5233). */
  async function follow(cdp: CDPSession) {
    const { id } = Tree.parse(await cdp.send('Page.getFrameTree')).frameTree.frame;
    const over = () => {
      leaves?.end();
      leaves = null;
    };
    cdp.on('Page.frameRequestedNavigation', (event: unknown) => {
      if (leaves !== null || Asked.safeParse(event).data?.frameId !== id) return;
      let end = () => undefined as void;
      leaves = { done: new Promise((resolve) => (end = resolve)), end: () => end() };
    });
    cdp.on('Page.frameNavigated', (event: unknown) => {
      if (Came.safeParse(event).data?.frame.id === id) over();
    });
    cdp.on('Page.frameStoppedLoading', (event: unknown) => {
      if (Ended.safeParse(event).data?.frameId === id) over();
    });
    cdp.on('close', over);
  }

  const main = page.mainFrame();
  const ready = session().then(async (cdp) => {
    await attach(main, cdp);
    await follow(cdp);
  });
  ready.catch(() => undefined);
  page.on('framenavigated', (frame) => {
    if (frame === main || roots.has(frame)) return;
    roots.set(frame, null);
    const lost = () => void roots.delete(frame);
    // A frame in the process of the one around it has no session, and needs none.
    void ready
      .then(() => page.context().newCDPSession(frame))
      .then((cdp) => {
        roots.set(frame, cdp);
        cdp.on('close', lost);
        return attach(frame, cdp);
      })
      .catch(lost);
  });
  page.on('framedetached', (frame) => roots.delete(frame));

  const documents: PageDocuments = {
    ready,
    heard: (id) => words.get(id) ?? new Set(),
    leaving: () => leaves?.done ?? null,
    onBegin(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  pages.set(page, documents);
  return documents;
}
