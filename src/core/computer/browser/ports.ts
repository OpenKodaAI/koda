import type { CDPSession, Download, Page } from 'playwright-core';

/**
 * What the browser engine offers inside `core/computer` (L23 §5.1): the pages of a run. The session
 * and the tools use this port, never a context or a page of another run.
 */

/** One page of one run. `id` counts up inside the run and is what a model names (`1`, `2`). */
export interface RunPage {
  readonly id: string;
  /** Use it inside `during`, so that a crash and a refused document become catalogued errors. */
  readonly page: Page;
}

/** What a navigation reached. `httpStatus` is null for `about:blank` and a move inside a page. */
export interface NavigationResult {
  url: string;
  title: string;
  httpStatus: number | null;
}

/** A document that the network guard or the scheme rule refused. A scheme has an empty host. */
export interface BlockedDocument {
  host: string;
}

export interface BrowserPages {
  /** Whether the browser of the run was started without a window. True without a lease. */
  headless(runId: string): boolean;
  /** In the order they were opened. Empty for a run without a lease. */
  list(runId: string): readonly RunPage[];
  /** The page that was opened or chosen last and is still open. */
  active(runId: string): RunPage | undefined;
  /** Rejects with `browser.too_many_pages` above four. The new page is the active one. */
  open(runId: string): Promise<RunPage>;
  /** Undefined when the run has no such page. */
  activate(runId: string, pageId: string): RunPage | undefined;
  close(runId: string, pageId: string): Promise<void>;
  /**
   * Resolves when the document is parsed. Rejects with `browser.url_blocked`,
   * `browser.page_failed` or `browser.crashed`.
   */
  navigate(
    runId: string,
    pageId: string,
    url: string,
    options: { timeoutMs: number; signal: AbortSignal },
  ): Promise<NavigationResult>;
  /**
   * Runs an action of the page. When the browser ends meanwhile, it rejects at once with
   * `browser.crashed`. When the action led to a refused document, it rejects with
   * `browser.url_blocked`. Other errors pass through.
   */
  during<T>(runId: string, pageId: string, action: (page: Page) => Promise<T>): Promise<T>;
  /** The document that was refused since the last one that loaded, also after a late link. */
  blocked(runId: string, pageId: string): BlockedDocument | null;
  /** One session for each page. It ends with the page. */
  cdp(runId: string, pageId: string): Promise<CDPSession>;
  /**
   * The next download of this page that `accept` takes belongs to the caller. Every other download is
   * cancelled and leaves no file. The caller saves or cancels it.
   */
  takeDownload(
    runId: string,
    pageId: string,
    start: (page: Page) => Promise<void>,
    options: {
      timeoutMs: number;
      signal: AbortSignal;
      accept?: (download: Download) => boolean | Promise<boolean>;
    },
  ): Promise<Download>;
}
