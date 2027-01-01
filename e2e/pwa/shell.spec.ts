import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Page, WebSocket } from '@playwright/test';
import { freePort } from '../../test/fixtures/m10-remote-phone';
import { createHome, type Home } from './core';
import { expect, test } from './fixtures';
import { tunnelFront, type Front } from './front';
import { pair, ready } from './phone';

/** Two builds of the shell: the one of `pnpm e2e:pwa`, and the one of the next release. */

const ROOT = resolve(import.meta.dirname, '../..');
const NEXT = 'next-build';
let folder: string;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  folder = await mkdtemp(join(tmpdir(), 'koda-pwa-next-'));
  await promisify(execFile)(process.execPath, ['scripts/build-pwa.mjs', join(folder, 'pwa')], {
    cwd: ROOT,
    env: { ...process.env, KODA_BUILD_ID: NEXT },
  });
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

/** A paired phone whose worker has the old shell, and the Core after its update. */
async function updated(home: Home, front: Front, page: Page) {
  const first = await home.first();
  const port = await freePort();
  front.leadTo(port);
  await first.client.remote.configure({ reach: 'tunnel', publicOrigin: front.origin, port });
  await first.client.remote.enable({});
  await pair(page, first.client);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await ready(page);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated');
  await page.goto('about:blank');
  await first.stop();
}

/** The messages of each connection of the page, and each time that it loaded. */
function watch(page: Page) {
  const sent: number[] = [];
  page.on('websocket', (socket: WebSocket) => {
    const at = sent.push(0) - 1;
    socket.on('framesent', () => (sent[at] = (sent[at] ?? 0) + 1));
  });
  return sent;
}
const scriptOf = async (dir: string) =>
  /assets\/index-[\w-]+\.js/.exec(await readFile(join(dir, 'index.html'), 'utf8'))?.[0] ?? '-';

/** Comes back to a Core of the next build and ends with this shell. Answers with what was sent. */
async function comesBack(page: Page, shell: string) {
  const [home, front] = [await createHome(), await tunnelFront()];
  try {
    await updated(home, front, page);
    front.serve(shell);
    const sent = watch(page);
    const { client } = await home.start(NEXT);
    await home.unlock(client);
    await expect.poll(async () => (await client.remote.status({})).state).toBe('listening');
    await page.goto(`${front.origin}/`);
    await ready(page);
    const script = await scriptOf(shell);
    await expect
      // The page can load again while it is asked.
      .poll(() =>
        page.evaluate(() => [...document.scripts].map(({ src }) => src).join()).catch(() => ''),
      )
      .toContain(script);
    // The last page talks to the Core.
    await expect.poll(() => sent.at(-1)).toBeGreaterThan(1);
    return sent;
  } finally {
    await front.close();
    await home.close();
  }
}

test('L24 AC 26: a shell of another build loads again before its first call', async ({ page }) => {
  const sent = await comesBack(page, join(folder, 'pwa'));
  // The first page showed its key and nothing else: no call left it.
  expect(sent).toHaveLength(2);
  expect(sent[0]).toBe(1);
});

test('L30 AC 29: the waiting worker takes over once, and a server with the old shell makes no loop', async ({
  page,
}) => {
  const sent = await comesBack(page, join(folder, 'pwa'));
  expect(sent).toHaveLength(2);
  const states = await page.evaluate(async () => {
    const { active, waiting } = (await navigator.serviceWorker.getRegistration()) ?? {};
    return { active: active?.state, waiting: waiting?.state };
  });
  expect(states).toEqual({ active: 'activated' });

  const old = join(ROOT, 'out/pwa');
  expect(await comesBack(page, old)).toHaveLength(1);
});
