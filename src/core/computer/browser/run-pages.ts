import type { BrowserContext, Page } from 'playwright-core';
import { KodaError } from '../../kernel';
import { routeSchemes } from './document-guard';
import { createPageState, type PageState } from './page-state';
import { createRefusals } from './refusals';

/** One run holds at most four pages (L23 §5.1). */
export const MAX_PAGES = 4;

interface RunSlot {
  pages: Map<string, PageState>;
  active: string | null;
  next: number;
  /** Pages that are being opened count towards the limit. */
  opening: number;
}

/**
 * The pages of each run in one context. A popup belongs to the run of the page that opened it. A page
 * that no run owns closes at once.
 */
export interface RunPages {
  add(runId: string): void;
  has(runId: string): boolean;
  runs(): readonly string[];
  list(runId: string): readonly PageState[];
  find(runId: string, pageId: string): PageState | undefined;
  active(runId: string): PageState | undefined;
  activate(runId: string, pageId: string): PageState | undefined;
  open(runId: string): Promise<PageState>;
  drop(runId: string): Promise<void>;
  refused(host: string, port: number): void;
}

const quiet = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    () => undefined,
  );

export async function createRunPages(context: BrowserContext): Promise<RunPages> {
  const runs = new Map<string, RunSlot>();
  const owners = new Map<Page, { runId: string; state: PageState }>();
  const refusals = createRefusals();
  /** The calls of `newPage` in flight: such a page has no opener, like one of nobody. */
  const pending = new Set<Promise<unknown>>();

  function register(runId: string, slot: RunSlot, page: Page, opener?: PageState): PageState {
    const known = owners.get(page);
    if (known) return known.state;
    slot.next += 1;
    const state = createPageState(String(slot.next), page, refusals);
    slot.pages.set(state.id, state);
    slot.active = state.id;
    owners.set(page, { runId, state });
    page.on('close', () => {
      owners.delete(page);
      slot.pages.delete(state.id);
      if (slot.active === state.id) slot.active = [...slot.pages.keys()].at(-1) ?? null;
    });
    page.on('download', (download) => {
      // A link can open a page to download a file, so the page before it may be the one that waits.
      const taken = async () =>
        (await state.offer(download)) || ((await opener?.offer(download)) ?? false);
      void taken().then(
        (yes) => (yes ? undefined : quiet(download.cancel().then(() => download.delete()))),
        () => quiet(download.cancel()),
      );
    });
    return state;
  }

  /** No site is loaded before Koda is the first in each document (R5229). */
  async function begin(state: PageState): Promise<PageState> {
    try {
      await state.documents.ready;
      return state;
    } catch (error) {
      await quiet(state.page.close());
      throw error;
    }
  }

  async function adopt(page: Page) {
    const opener = await page.opener().catch(() => null);
    const owner = opener ? owners.get(opener) : undefined;
    const slot = owner ? runs.get(owner.runId) : undefined;
    if (owner && slot && slot.pages.size + slot.opening < MAX_PAGES && !page.isClosed()) {
      register(owner.runId, slot, page, owner.state);
      return;
    }
    if (!opener) await Promise.allSettled([...pending]);
    if (!owners.has(page)) await quiet(page.close());
  }

  await routeSchemes(context, (page) => {
    if (page) owners.get(page)?.state.refuseScheme();
  });
  context.on('page', (page) => void quiet(adopt(page)));

  const slotOf = (runId: string) => {
    const slot = runs.get(runId);
    if (!slot) throw new KodaError('computer.ended');
    return slot;
  };
  return {
    add(runId) {
      if (!runs.has(runId))
        runs.set(runId, { pages: new Map(), active: null, next: 0, opening: 0 });
    },
    has: (runId) => runs.has(runId),
    runs: () => [...runs.keys()],
    list: (runId) => [...(runs.get(runId)?.pages.values() ?? [])],
    find: (runId, pageId) => runs.get(runId)?.pages.get(pageId),
    active(runId) {
      const slot = runs.get(runId);
      return slot?.active ? slot.pages.get(slot.active) : undefined;
    },
    activate(runId, pageId) {
      const slot = runs.get(runId);
      const state = slot?.pages.get(pageId);
      if (slot && state) slot.active = pageId;
      return state;
    },
    async open(runId) {
      const slot = slotOf(runId);
      if (slot.pages.size + slot.opening >= MAX_PAGES)
        throw new KodaError('browser.too_many_pages');
      slot.opening += 1;
      const made = context.newPage().then((page) => {
        // The run can end while its page opens.
        if (runs.get(runId) === slot) return begin(register(runId, slot, page));
        return quiet(page.close()).then(() => {
          throw new KodaError('computer.ended');
        });
      });
      pending.add(made);
      try {
        return await made;
      } finally {
        pending.delete(made);
        slot.opening -= 1;
      }
    },
    async drop(runId) {
      const slot = runs.get(runId);
      runs.delete(runId);
      await Promise.all([...(slot?.pages.values() ?? [])].map(({ page }) => quiet(page.close())));
    },
    refused: (host, port) => refusals.add(`${host}:${port}`),
  };
}
