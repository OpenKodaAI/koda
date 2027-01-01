import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { rpc } from '../../e2e/electron/launch';
import { record } from '../../test/fixtures/perf-record';
import { go, markOf } from './probe';
import { send, sessions } from './sessions';
import { startStreamServer } from './stream-server';
import { test } from './window';

/** The chats of `W-soak` (L27 §5.1), with a look at other pages between two of them. */
const CHATS = 50;
const PAGES = ['/home', '/reports', '/agents'];

/** What the window holds when everything that nobody reaches is gone. */
async function heapMb(app: ElectronApplication, page: Page): Promise<number> {
  const session = await app.context().newCDPSession(page);
  for (let n = 0; n < 2; n++) await session.send('HeapProfiler.collectGarbage');
  const { usedSize } = await session.send('Runtime.getHeapUsage');
  await session.detach();
  return usedSize / 1024 ** 2;
}

test('L27 B27: a day of chats leaves the heap of the window as it was', async ({ desk }) => {
  const server = await startStreamServer();
  try {
    const { app, page } = await desk.launch(desk.place(), {
      KODA_TEST_PROVIDER_BASE: server.url,
    });
    const ids = await sessions(app, server);
    const active = async () =>
      (await rpc<{ items: unknown[] }>(app, 'runs.listActive', {})).items.length;
    const heap: number[] = [];
    for (let n = 1; n <= CHATS; n++) {
      const id = String(ids[n % ids.length]);
      await go(page, `#/chat/${id}`);
      await expect(page.locator('main [role="log"]')).toBeVisible();
      // Long enough for one call of a tool and the text after it.
      server.talkFor(4_600);
      await send(app, [id]);
      await expect.poll(active).toBeGreaterThan(0);
      await expect.poll(active, { timeout: 30_000 }).toBe(0);
      for (const route of PAGES) {
        const before = await page.evaluate(() => performance.now());
        await go(page, `#${route}`);
        await markOf(page, `route:${route}`, before);
      }
      if (n % 13 === 0 || n === CHATS) heap.push(await heapMb(app, page));
    }
    const quarter = heap[0] ?? Number.NaN;
    const end = heap.at(-1) ?? Number.NaN;
    record('B27.renderer', Math.max(0, end - quarter), 1, { quarter, end });
  } finally {
    await server.close();
  }
});
