import type { Browser } from 'playwright-core';
import * as z from 'zod';
import { KodaError, type Logger } from '../../kernel';
import type { ProcessRegistry } from '../../processes';
import type { BrowserProcess } from './open-context';

const Processes = z.object({
  processInfo: z.array(z.object({ type: z.string(), id: z.int().positive() })),
});

/**
 * Puts the browser that the library started into the table of processes and tells main, whose stop
 * works without the Core (L23 §5.7). The browser itself names its process.
 */
export async function registerBrowser(
  browser: Browser | null,
  deps: {
    registry: Pick<ProcessRegistry, 'adopt'>;
    executablePath: string;
    platform: NodeJS.Platform;
    /** `computer.browserProcess`. A Core without a window has nobody to tell. */
    report(process: { pid: number; pgid: number | null; running: boolean }): Promise<void>;
    logger: Logger;
  },
): Promise<BrowserProcess> {
  const session = await browser?.newBrowserCDPSession();
  if (!session) throw new KodaError('core.internal', { detail: 'no session of the browser' });
  const { processInfo } = Processes.parse(await session.send('SystemInfo.getProcessInfo'));
  await session.detach();
  const pid = processInfo.find(({ type }) => type === 'browser')?.id;
  if (pid === undefined) throw new KodaError('core.internal', { detail: 'no browser process' });
  // The arguments hold the port of the listener and the folder of a person: only the program.
  const adopted = deps.registry.adopt({
    owner: 'browser',
    pid,
    command: deps.executablePath,
    args: [],
  });
  const pgid = deps.platform === 'win32' ? null : pid;
  const tell = (running: boolean) => {
    deps.report({ pid, pgid, running }).catch(() => {
      deps.logger.debug('browser.report_failed', { running });
    });
  };
  tell(true);
  let over = false;
  return {
    kill: async () => {
      await adopted.stop(0);
    },
    ended() {
      if (over) return;
      over = true;
      adopted.ended(null);
      tell(false);
    },
  };
}
