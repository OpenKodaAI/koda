import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { test } from './desktop';
import { observeLinks } from './deep-links';
import { trackPage } from './frame-page';
import { mainWindow, rpc, supervisor as supervisorOf, type SupervisorView } from './launch';

/**
 * M0 walking skeleton, end to end: the app boots, the renderer gets a port to the Core and shows
 * `system.info` in Settings → About; it still works after a renderer reload and after the Core
 * process is killed and restarted by the supervisor.
 */
let app: ElectronApplication;
let page: Page;

const supervisor = (): Promise<SupervisorView> => supervisorOf(app);

async function restartCore(first: SupervisorView) {
  if (!first.pid || first.pid <= 1 || first.state !== 'running')
    throw new Error('Missing test Core');
  process.kill(first.pid, 'SIGKILL');
  await expect
    .poll(supervisor, { timeout: 15_000 })
    .toMatchObject({ coreEpoch: first.coreEpoch + 1, state: 'running' });
  expect((await supervisor()).pid).not.toBe(first.pid);
}

/** Mounts Settings → About afresh, so it makes a new `system.info` call. */
async function openAbout(): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/settings/general';
  });
  await expect(page.getByTestId('core-info')).toHaveCount(0);
  await page.evaluate(() => {
    window.location.hash = '#/settings/about';
  });
}

test.beforeEach(async ({ desktop }) => {
  app = await desktop.launch();
  page = await mainWindow(app);
});

test('the renderer reaches the Core, survives a reload and a Core restart', async () => {
  const contract = (await import('../../src/contracts/version')).CONTRACT_VERSION;
  const info = page.getByTestId('core-info');

  await expect(page).toHaveURL(/^app:\/\/koda\//);
  // A fresh workspace is sent to onboarding once (L26 §9); open About after that redirect, or
  // the redirect can land on top of it.
  await expect(page).toHaveURL(/#\/welcome/, { timeout: 15_000 });
  await openAbout();
  await expect(info).toContainText(contract, { timeout: 15_000 });
  const first = await supervisor();
  expect(first).toMatchObject({ state: 'running', coreEpoch: 1 });

  // A renderer reload gets a new port from the same Core.
  await page.reload();
  await expect(page).toHaveURL(/#\/welcome/, { timeout: 15_000 });
  await openAbout();
  await expect(info).toContainText(contract, { timeout: 15_000 });
  expect(await supervisor()).toMatchObject({ pid: first.pid, coreEpoch: 1 });

  // Kill the Core; the supervisor restarts it and hands the renderer a new port.
  await restartCore(first);

  // The next call (a fresh mount of About) succeeds through the new port.
  await openAbout();
  await expect(info).toContainText(contract, { timeout: 15_000 });
});

test('R5872: the system draws the window in the theme of Koda, from the first frame of the page', async () => {
  const look = () =>
    app.evaluate(({ nativeTheme, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((one) =>
        one.webContents.getURL().startsWith('app://koda/'),
      );
      return [nativeTheme.themeSource, window?.getBackgroundColor().toLowerCase()];
    });
  await expect(page).toHaveURL(/#\/welcome/, { timeout: 15_000 });
  // Linux has no material, and the page knows that from its window.
  const material = await page.evaluate(() => window.koda?.frameMaterial);
  if (process.platform === 'linux') expect(material).toBe(false);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-frame', material ? 'translucent' : 'solid');

  await page.evaluate(() => {
    window.location.hash = '#/settings/appearance';
  });
  await page.getByRole('radio', { name: 'Light' }).click();
  // Electron gives no alpha: a window with a material is clear, which reads as black.
  const light = ['light', material ? '#000000' : '#ebebf0'];
  await expect.poll(look).toEqual(light);

  // As after a start, when the Core has no change to tell.
  await app.evaluate(({ nativeTheme }) => void (nativeTheme.themeSource = 'system'));
  await page.reload();
  await expect.poll(look).toEqual(light);
});

test('L03 AC 19: the app checks microphone access but denies camera and location', async () => {
  const states = await page.evaluate(async () => {
    const microphone = await navigator.permissions.query({ name: 'microphone' });
    const camera = await navigator.permissions.query({ name: 'camera' });
    const location = await navigator.permissions.query({ name: 'geolocation' });
    return [microphone.state, camera.state, location.state];
  });
  expect(states).toEqual(['granted', 'denied', 'denied']);
});

test('L03 AC 13: the renderer and its session reject a direct remote image and local file access', async () => {
  const remote = 'https://example.com/x.png';
  const local = pathToFileURL(resolve('out/renderer/index.html')).href;
  const probe = await app.evaluateHandle(({ BrowserWindow }) => {
    const ui = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith('app://koda/'),
    )?.webContents.session;
    if (!ui) throw new Error('missing renderer session');
    // Even if the filter regresses, the request can only reach a local test response.
    let requests = 0;
    ui.protocol.handle('https', () => {
      requests++;
      return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', {
        headers: { 'Content-Type': 'image/svg+xml' },
      });
    });
    return {
      async result(url: string) {
        try {
          const response = await ui.fetch(url);
          await response.body?.cancel();
          return response.status;
        } catch (error) {
          return error instanceof Error ? error.message : 'unknown';
        }
      },
      requests: () => requests,
      restore: () => ui.protocol.unhandle('https'),
    };
  });
  try {
    const loaded = await page.evaluate(
      (url) =>
        new Promise<boolean>((done) => {
          const image = new Image();
          image.onload = () => done(true);
          image.onerror = () => done(false);
          image.src = url;
        }),
      remote,
    );
    expect(loaded).toBe(false);
    // The page CSP can reject an image before it reaches the session. Probe that layer independently.
    const check = (url: string) => probe.evaluate((p, target) => p.result(target), url);
    expect(await check('app://koda/index.html')).toBe(200);
    const blocked = 'net::ERR_BLOCKED_BY_CLIENT';
    expect({
      remote: await check(remote),
      local: await check(local),
      requests: await probe.evaluate((p) => p.requests()),
    }).toEqual({ remote: blocked, local: blocked, requests: 0 });
  } finally {
    await probe.evaluate((p) => p.restore());
    await probe.dispose();
  }
});

test('L03 AC 18: a new link reaches the OS opener once and cannot navigate or open an Electron window', async () => {
  const before = page.url().split('#')[0];
  const probe = await observeLinks(app);
  try {
    expect(await page.evaluate(() => window.open('https://x') === null)).toBe(true);
    await page.evaluate(() => window.location.assign('https://x'));
    await expect
      .poll(() => probe.evaluate((p) => p.result()))
      .toEqual({
        opened: ['https://x/'],
        prevented: 'https://x/',
        windows: 1,
      });
    expect(page.url().split('#')[0]).toBe(before);
  } finally {
    await probe.evaluate((p) => p.restore());
    await probe.dispose();
  }
});

test('L03 §5.8: a renderer reload keeps its origin, Core process and session data', async () => {
  await expect.poll(async () => (await supervisor()).state).toBe('running');
  const before = await supervisor();
  await page.evaluate(() => sessionStorage.setItem('reloadFixture', 'retained'));
  await Promise.all([
    page.waitForEvent('domcontentloaded', { timeout: 5_000 }),
    page.evaluate(() => location.reload()),
  ]);
  expect(await page.evaluate(() => sessionStorage.getItem('reloadFixture'))).toBe('retained');
  expect(await supervisor()).toEqual(before);
});

test('L30 AC 12: reopening a page after Core restart mints a grant for the new port', async ({
  desktop,
}) => {
  const { CONTRACT_VERSION } = await import('../../src/contracts/version');
  const hello = () =>
    rpc<{ instanceId: string; dataEpoch: string; changeSeqHead: number }>(app, 'system.hello', {
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'desktop', version: CONTRACT_VERSION },
    });
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E04',
  });
  const { id, agentId } = await trackPage(app, desktop);
  await page.reload();
  const openPage = () =>
    page.evaluate(
      (route) => {
        location.hash = route;
      },
      '#/agents/' + agentId + '?section=artifacts&artifact=' + id,
    );
  const frame = page.getByRole('dialog').locator('iframe');
  const ready = frame.contentFrame().locator('#ready');
  const checkSnapshot = async () => {
    await expect(ready).toHaveText('Snapshot');
    await expect(ready).toHaveCSS('color', 'rgb(17, 34, 51)');
  };
  await openPage();
  await checkSnapshot();
  const original = await frame.elementHandle();
  const start = performance.now();
  await page.keyboard.press('Escape');
  await expect(frame).toHaveCount(0);
  const before = await hello();

  await restartCore(await supervisor());
  await rpc(app, 'vault.unlock', { passphrase: desktop.passphrase });
  const after = await hello();
  expect(after.instanceId === before.instanceId && after.dataEpoch === before.dataEpoch).toBe(true);
  expect(after.changeSeqHead).toBeGreaterThanOrEqual(before.changeSeqHead);
  await openPage();
  await expect(frame).toHaveCount(1);
  expect(performance.now() - start).toBeLessThan(60_000);
  expect(
    await frame.evaluate(
      (next, old) => next.getAttribute('src') !== old.getAttribute('src'),
      original,
    ),
  ).toBe(true);
  await checkSnapshot();
});
