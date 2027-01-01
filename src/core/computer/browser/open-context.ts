import type { BrowserContext, BrowserType } from 'playwright-core';
import type { BrowserEgress, BrowserListener } from '../../egress-proxy';
import type { Clock, Logger } from '../../kernel';
import { closeClipboard } from './clipboard';
import type { LaunchOptions } from './launch-args';
import { usesListener } from './own-proxy';
import { createRunPages, type RunPages } from './run-pages';

/** The process of one browser, in the table of the Core and known to main (L23 §5.1, §5.7). */
export interface BrowserProcess {
  /** Ends the whole group. */
  kill(): Promise<void>;
  ended(): void;
}

export interface OpenContext {
  readonly id: string;
  readonly profileId: string;
  readonly headless: boolean;
  readonly pages: RunPages;
  /** False from the moment it closes or its browser ends. */
  alive(): boolean;
  /** The browser ended without `close`. */
  onLost(listener: () => void): () => void;
  /** Resolves when nothing of it runs any more. */
  close(): Promise<void>;
}

/** How long a browser may take to end by itself. The stop of the person waits a second at most. */
const CLOSE_MS = 700;
/**
 * How long a killed browser may take. Windows only knows a process by its number, which another
 * program can have by now, and then nothing would ever tell that it is gone (R5357).
 */
const KILL_MS = 5_000;
/**
 * How long a browser may take after it let go of Koda. It still writes its profile then, and a killed
 * one could lose a login. A Windows with many tabs can stay there for more than a minute (R5655).
 */
const LEAVE_MS = 5_000;

/** Everything a context needs exists before the browser starts, and goes when it ends. */
export async function openContext(input: {
  id: string;
  profileId: string;
  chromium: BrowserType;
  egress: BrowserEgress;
  allowPrivate: Parameters<BrowserEgress['openBrowser']>[0]['allowPrivate'];
  profileDir: string;
  optionsFor(listener: BrowserListener): LaunchOptions;
  register(context: BrowserContext): Promise<BrowserProcess>;
  /** After the browser ended, for the temporary folder of downloads and the size of the profile. */
  cleanUp(): Promise<void>;
  clock: Clock;
  logger: Logger;
}): Promise<OpenContext> {
  const { id, profileId, clock } = input;
  const listener = await input.egress.openBrowser({
    contextId: id,
    allowPrivate: input.allowPrivate,
  });
  let context: BrowserContext | undefined;
  let child: BrowserProcess | undefined;
  let pages: RunPages;
  const options = input.optionsFor(listener);
  let gone: () => void = () => undefined;
  const disconnected = new Promise<void>((resolve) => (gone = resolve));

  const finish = async () => {
    child?.ended();
    await listener.close();
    await input.cleanUp();
  };
  const within = async <T>(ms: number, work: Promise<T>): Promise<T | 'late'> => {
    let cancel: () => void = () => undefined;
    const late = new Promise<'late'>((resolve) => {
      cancel = clock.setTimer(ms, () => resolve('late'));
    });
    const over = await Promise.race([work, late]);
    cancel();
    return over;
  };
  const kill = async () => {
    const over = await within(KILL_MS, child?.kill() ?? Promise.resolve());
    // It reaches nothing any more: its listener goes now.
    if (over === 'late') input.logger.warn('browser.not_ended', { contextId: id });
  };
  const end = async () => {
    if (context) {
      const closed = context.close().then(
        () => 'closed' as const,
        () => 'late' as const,
      );
      const left = disconnected.then(() => 'left' as const);
      let over = await within(CLOSE_MS, Promise.race([closed, left]));
      if (over === 'left') over = await within(LEAVE_MS, closed);
      if (over !== 'closed') await kill();
    }
    await finish();
  };

  try {
    context = await input.chromium.launchPersistentContext(input.profileDir, options);
    context.once('close', () => gone());
    child = await input.register(context);
    // Before any page of a run. A browser that keeps the clipboard open is not used.
    await closeClipboard(context);
    await usesListener(context, listener);
    pages = await createRunPages(context);
  } catch (error) {
    await end();
    throw error;
  }
  listener.onBlocked(({ host, port }) => pages.refused(host, port));

  let state: 'open' | 'closing' | 'lost' = 'open';
  let closing: Promise<void> | undefined;
  const losses = new Set<() => void>();
  void disconnected.then(() => {
    if (state !== 'open') return;
    state = 'lost';
    closing = kill().then(finish);
    input.logger.warn('browser.lost', { contextId: id });
    for (const listener of losses) listener();
  });
  return {
    id,
    profileId,
    headless: options.headless ?? true,
    pages,
    alive: () => state === 'open',
    onLost(listener) {
      losses.add(listener);
      return () => losses.delete(listener);
    },
    close() {
      if (state === 'open') {
        state = 'closing';
        closing = end();
      }
      return closing ?? Promise.resolve();
    },
  };
}
