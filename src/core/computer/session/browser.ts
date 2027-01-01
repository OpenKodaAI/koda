import type { Locator, Page } from 'playwright-core';
import { KodaError } from '../../kernel';
import type { BrowserEngine, BrowserProfiles } from '../ports';
import type { BrowserPages } from '../browser/ports';
import type { SessionBrowser } from './ports';

/** What of a page a picture has to cover. Without an answer there is no picture. */
export type MaskOf = (runId: string, page: Page) => Promise<readonly Locator[]>;

/** The address of a page as anybody may read it, without what Koda typed and without a secret. */
export type AddressOf = (page: Page) => string | undefined;

/** Longer than the session waits, so that its own limit speaks first. */
const SCREENSHOT_MS = 6_000;

export interface SessionBrowserDeps {
  engine: Pick<BrowserEngine, 'acquire' | 'setInUse' | 'closeAll'> & {
    pages: Pick<BrowserPages, 'active' | 'during'>;
  };
  profiles: Pick<BrowserProfiles, 'forAgent'>;
}

/** The pages of a run as a session uses them (L23 §5.1, §5.3). */
export function sessionBrowser(
  { engine, profiles }: SessionBrowserDeps,
  maskOf: MaskOf = () => Promise.resolve([]),
  addressOf: AddressOf = () => undefined,
): SessionBrowser {
  return {
    async acquire(actor, signal) {
      // A run of this Core has the browser of this computer, wherever it works (L23 §5.11).
      const { id: profileId } = await profiles.forAgent(actor.agentId, null);
      return engine.acquire({ actor, profileId, signal });
    },
    setInUse: (contextId, id, inUse) => engine.setInUse(contextId, id, inUse),
    async capture(runId, signal) {
      const active = engine.pages.active(runId);
      if (!active) return null;
      const data = await engine.pages.during(runId, active.id, async (page) => {
        try {
          const mask = [...(await maskOf(runId, page))];
          return await page.screenshot({ type: 'png', timeout: SCREENSHOT_MS, mask });
        } catch (error) {
          // The text of the library can hold the address of the page.
          if (error instanceof KodaError || page.isClosed()) throw error;
          throw new KodaError('computer.capture_timeout');
        }
      });
      if (signal.aborted) throw new KodaError('computer.capture_timeout');
      return { format: 'encoded', data };
    },
    address(runId) {
      const active = engine.pages.active(runId);
      return active && !active.page.isClosed() ? addressOf(active.page) : undefined;
    },
    close: (runId) => engine.closeAll({ runId }),
  };
}
