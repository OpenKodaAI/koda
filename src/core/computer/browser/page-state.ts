import type { CDPSession, Download, Page, Request } from 'playwright-core';
import { allowedDocument, endpointOf, firstOf, watchFrames } from './document-guard';
import { watchDocuments, type PageDocuments } from './document-start';
import type { BlockedDocument, RunPage } from './ports';
import type { Refusals } from './refusals';

/** One page and what the browser said about its main document. */
export interface PageState extends RunPage {
  blocked(): BlockedDocument | null;
  /**
   * After a document failed, the browser still brings its error page. A navigation that starts before
   * it is reported as interrupted, so the next one waits for that page.
   */
  settled(): Promise<void>;
  /** An action starts. A refusal before it says nothing about a document that it asks for. */
  begin(): void;
  /** Counts the refused documents, so that a caller can tell an old one from a new one. */
  attempts(): number;
  refuseScheme(): void;
  /** The renderer of this page ended. */
  crashed(): boolean;
  onCrash(listener: () => void): () => void;
  cdp(): Promise<CDPSession>;
  /** What Koda has in each document of the page. */
  documents: PageDocuments;
  /** `take` says whether this download is the one that the caller waits for. */
  waitForDownload(take: (download: Download) => boolean | Promise<boolean>): () => void;
  /** Hands over a download when a caller waits for it. */
  offer(download: Download): Promise<boolean>;
}

/** It comes within a few milliseconds. The limit is there for a browser that brings none. */
const ERROR_PAGE_MS = 1_000;

export function createPageState(id: string, page: Page, refusals: Refusals): PageState {
  let chain: { first: Request; endpoint: string | null; mark: number } | null = null;
  /**
   * The browser tells of a request after the listener may already have refused it, so the place in
   * the order is that of the action or of the document before, not that of the request.
   */
  let from = refusals.mark();
  let scheme = false;
  let attempts = 0;
  let crashed = false;
  let errorPageDue = false;
  let session: Promise<CDPSession> | null = null;
  let taker: ((download: Download) => boolean | Promise<boolean>) | null = null;
  const crashes = new Set<() => void>();

  page.on('request', (request) => {
    if (!request.isNavigationRequest() || !isMain(request, page)) return;
    const first = firstOf(request);
    if (chain?.first !== first) {
      attempts += 1;
      scheme = false;
    }
    const mark = chain?.first === first ? chain.mark : from;
    chain = { first, endpoint: endpointOf(request.url()), mark };
  });
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    from = refusals.mark();
    errorPageDue = false;
  });
  page.on('requestfailed', (request) => {
    // An ended request, such as that of a download, leaves the page as it was.
    if (!request.isNavigationRequest() || !isMain(request, page)) return;
    errorPageDue = !/ERR_ABORTED/.test(request.failure()?.errorText ?? '');
  });
  page.on('crash', () => {
    crashed = true;
    for (const listener of crashes) listener();
  });
  const refuseScheme = () => {
    attempts += 1;
    scheme = true;
  };
  watchFrames(page, refuseScheme);
  const cdp = () => (session ??= page.context().newCDPSession(page));

  return {
    id,
    page,
    attempts: () => attempts,
    blocked() {
      if (scheme) return { host: '' };
      return chain?.endpoint ? refusals.since(chain.endpoint, chain.mark) : null;
    },
    async settled() {
      if (!errorPageDue) return;
      await page
        .waitForEvent('framenavigated', {
          predicate: (frame) => frame === page.mainFrame(),
          timeout: ERROR_PAGE_MS,
        })
        .catch(() => undefined);
      errorPageDue = false;
    },
    begin: () => void (from = refusals.mark()),
    refuseScheme,
    crashed: () => crashed,
    onCrash(listener) {
      crashes.add(listener);
      return () => crashes.delete(listener);
    },
    cdp,
    documents: watchDocuments(page, cdp),
    waitForDownload(take) {
      taker = take;
      return () => {
        if (taker === take) taker = null;
      };
    },
    async offer(download) {
      const asked = taker;
      if (!asked || !(await asked(download)) || taker !== asked) return false;
      taker = null;
      return true;
    },
  };
}

function isMain(request: Request, page: Page): boolean {
  try {
    return request.frame() === page.mainFrame();
  } catch {
    return allowedDocument(request.url());
  }
}
