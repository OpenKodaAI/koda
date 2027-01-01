import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { test, type DesktopScenario } from './desktop';
import { mainWindow, rpc } from './launch';
import { trackPage } from './frame-page';
import {
  fetchAllowed,
  probeIsolation,
  probeRedirect,
  proxyForApp,
  startFrameNetwork,
} from './frame-network';

interface TestSurface {
  kodaFrameTest: {
    frameUrl: KodaClient['artifacts']['frameUrl'];
    register: KodaClient['frames']['register'];
    fromPaths: KodaClient['uploads']['fromPaths'];
  };
}

async function setup(desktop: DesktopScenario, args: string[] = []) {
  const app = await desktop.launch({ args });
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await page.waitForFunction(() => !!(globalThis as unknown as TestSurface).kodaFrameTest);
  return { app, page };
}

async function assertFrameSession(app: ElectronApplication) {
  const state = await app.evaluate(async ({ BrowserWindow, session }) => {
    const wc = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith('app://koda/'),
    )?.webContents;
    if (!wc) throw new Error('Missing application window');
    const domains = ['https://blocked.frames.test', 'https://api.vendor.test.other'];
    if (process.platform === 'linux')
      domains.push('https://api.vendor.test:444', 'https://127.0.0.1', 'http://api.vendor.test');
    const denied = await Promise.all(domains.map((host) => wc.session.resolveProxy(host)));
    return {
      same: wc.session === session.defaultSession,
      child: wc.mainFrame.frames.some((f) => f.url.startsWith('koda-frame:')),
      workers: Object.keys(wc.session.serviceWorkers.getAllRunning()).length,
      restricted: denied.every((proxy) => proxy === 'PROXY 127.0.0.1:9'),
    };
  });
  expect(state).toEqual({ same: true, child: true, workers: 0, restricted: true });
}

async function mount(page: Page, id: string, url: string) {
  await page.evaluate(
    ({ id, url }) => {
      const child = document.createElement('iframe');
      child.id = id;
      child.setAttribute('sandbox', 'allow-scripts');
      child.referrerPolicy = 'no-referrer';
      child.allow = '';
      child.src = url;
      document.body.appendChild(child);
    },
    { id, url },
  );
}

async function loaded(page: Page, id: string, expected: string) {
  await expect(page.frameLocator('#' + id).locator('#ready')).toHaveText(expected);
  const child = await page.locator('#' + id).elementHandle();
  const frame = await child.contentFrame();
  if (!frame) throw new Error('No child frame');
  return frame;
}

test('L03 AC 15, L03 AC 55, L14 AC 14, L14 AC 35: desktop page and MCP traffic stay isolated through navigation and removal', async ({
  desktop,
}) => {
  const network = await startFrameNetwork();
  try {
    const { app, page } = await setup(desktop, network.args);
    await network.pin(app);
    const { id, dir } = await trackPage(app, desktop);
    const foreign = await rpc<{ url: string }>(app, 'artifacts.frameUrl', { id });
    await mount(page, 'foreign', foreign.url);
    const urls = await page.evaluate(async (id) => {
      const client = (globalThis as unknown as TestSurface).kodaFrameTest;
      const artifact = await client.frameUrl({ id });
      const widget = await client.register({
        kind: 'mcp-app',
        mcpResource: 'ui://koda-frames-test',
      });
      return { artifact: artifact.url, widget: widget.value.url };
    }, id);
    await writeFile(
      join(dir, 'widget.js'),
      'document.getElementById("ready").textContent="Changed"',
    );
    expect(await proxyForApp(app)).toBe('PROXY 127.0.0.1:9');
    await mount(page, 'page', urls.artifact);
    const artifact = await loaded(page, 'page', 'Snapshot');
    expect(await page.frameLocator('#foreign').locator('#ready').count()).toBe(0);
    await expect(artifact.locator('#ready')).toHaveCSS('color', 'rgb(17, 34, 51)');
    await mount(page, 'widget', urls.widget);
    const widget = await loaded(page, 'widget', 'Widget');
    expect(await proxyForApp(app)).toBe('DIRECT');
    await assertFrameSession(app);
    await network.checkpoint?.('documents');
    await probeRedirect(widget);
    expect(await fetchAllowed(widget, 'https://api.vendor.test/allowed')).toBe(true);
    await network.checkpoint?.('requests');
    const approvedConnections = network.connections();
    expect(approvedConnections).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().startsWith('app://koda/'),
      )?.webContents;
      if (!contents) throw new Error('Missing application target');
      const trace = globalThis as { blockedFrameNavigations?: number };
      trace.blockedFrameNavigations = 0;
      contents.on('will-frame-navigate', (event) => {
        if (!event.isMainFrame && event.defaultPrevented && event.url.includes('d'.repeat(32)))
          trace.blockedFrameNavigations = (trace.blockedFrameNavigations ?? 0) + 1;
      });
    });
    for (const frame of [artifact, widget]) {
      await probeIsolation(frame, network.port);
      for (const url of [
        'https://blocked.frames.test/blocked',
        'https://127.0.0.1:' + network.tls + '/literal',
        'https://api.vendor.test:444/port',
      ]) {
        expect(await fetchAllowed(frame, url)).toBe(false);
      }
      await frame.evaluate(() => {
        // Chromium can replace a document before will-frame-navigate on a CSP violation.
        // A second URL on the same scheme has to reach the native guard.
        location.href = location.href.replace(/[a-f0-9]{32}/, 'd'.repeat(32));
      });
    }
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as { blockedFrameNavigations?: number }).blockedFrameNavigations,
        ),
      )
      .toBe(2);
    expect(await fetchAllowed(artifact, 'https://api.vendor.test/artifact')).toBe(false);
    await expect(widget.locator('#ready')).toHaveText('Widget');
    await page.locator('#widget').evaluate((node) => node.remove());
    await expect.poll(() => proxyForApp(app)).toBe('PROXY 127.0.0.1:9');
    expect(await fetchAllowed(artifact, 'https://api.vendor.test/revoked')).toBe(false);
    await expect(artifact.locator('#ready')).toHaveText('Snapshot');
    expect(page.url().startsWith('app://koda/')).toBe(true);
    expect(network.connections()).toBe(approvedConnections);
    await network.assertOnlyApproved(app);
  } finally {
    await network.close();
  }
});

test('L03 AC 57, L14 AC 5: only the native drop can mint one grant on the attached renderer port', async ({
  desktop,
}) => {
  const { page } = await setup(desktop);
  const file = join(desktop.homeDir, 'drop.txt');
  await writeFile(file, 'Approved text');
  await page.evaluate(() => {
    for (const type of ['dragenter', 'dragover'])
      window.addEventListener(type, (event) => event.preventDefault(), true);
    window.addEventListener(
      'drop',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        const files = Array.from(event.dataTransfer?.files ?? []);
        const claim = window.koda?.grantDroppedFiles;
        if (!claim || !event.isTrusted) return;
        const grant = claim(files);
        const client = (globalThis as unknown as TestSurface).kodaFrameTest;
        const outcome = async () => {
          const grants = await grant;
          const uploaded = await client.fromPaths({ grants });
          const replay = await client.fromPaths({ grants }).then(
            () => false,
            (error: unknown) =>
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 'upload.grant_invalid',
          );
          const reuse = await claim(files).then(
            () => true,
            () => false,
          );
          return { size: uploaded.value[0]?.sizeBytes, rejectedReplay: replay, reuse };
        };
        (globalThis as { dropResult?: unknown }).dropResult = outcome().catch(() => null);
      },
      true,
    );
  });
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
    await cdp.send('Input.dispatchDragEvent', {
      type,
      x: 60,
      y: 80,
      data: { items: [], files: [file], dragOperationsMask: 1 },
    });
  await expect
    .poll(() => page.evaluate(() => (globalThis as { dropResult?: unknown }).dropResult))
    .toEqual({ size: 13, rejectedReplay: true, reuse: false });
});

test('L15 AC 17: unique opaque windows attest a native click but never a synthetic click', async ({
  desktop,
}) => {
  const { page } = await setup(desktop);
  // A background Electron window can ignore its first pointer event on macOS.
  // Keep focus local to this test target without bringing the app to the foreground.
  await page.locator('main button').first().waitFor();
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const urls = await page.evaluate(async () => {
    const client = (globalThis as unknown as TestSurface).kodaFrameTest;
    const register = async () =>
      (await client.register({ kind: 'mcp-app', mcpResource: 'ui://koda-frames-test' })).value.url;
    const trace: { challenge?: string; hits: number } = { hits: 0 };
    Object.assign(globalThis, { gestureTrace: trace });
    window.addEventListener('message', (event) => {
      const child = document.querySelector<HTMLIFrameElement>('#trusted');
      if (!child || event.source !== child.contentWindow || event.origin !== 'null') return;
      if (event.data === 'synthetic-complete') Object.assign(trace, { complete: true });
      if (!trace.challenge && typeof event.data?.kodaGesture === 'string')
        trace.challenge = event.data.kodaGesture;
      if (
        trace.challenge &&
        trace.challenge === event.data?.kodaGesture &&
        Number.isSafeInteger(event.data?.at)
      )
        trace.hits++;
    });
    return Promise.all([register(), register()]);
  });
  const [first, second] = urls;
  if (!first || !second) throw new Error('Missing frame grants');
  expect(first).toMatch(/^koda-frame:\/\/[a-f0-9]{32}\/$/);
  expect(first).not.toEqual(second);
  await mount(page, 'trusted', first);
  // Onboarding owns a full viewport. Its first layout must not move the click target.
  await page
    .locator('#trusted')
    .evaluate((node) =>
      Object.assign(node.style, { position: 'fixed', top: '100px', left: '100px', zIndex: '1000' }),
    );
  const frame = await loaded(page, 'trusted', 'Widget');
  const trace = () =>
    page.evaluate(
      () =>
        (
          globalThis as unknown as {
            gestureTrace: { challenge?: string; hits: number; complete?: boolean };
          }
        ).gestureTrace,
    );
  await expect.poll(async () => (await trace()).challenge).toMatch(/^[a-f0-9]{32}$/);
  await frame.evaluate(() => {
    document.querySelector<HTMLElement>('#ready')?.click();
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    parent.postMessage('synthetic-complete', '*');
  });
  await expect.poll(trace).toMatchObject({ complete: true, hits: 0 });
  const ready = frame.locator('#ready');
  await ready.evaluate((element) => {
    element.tabIndex = 0;
    element.addEventListener('click', (event) =>
      element.setAttribute('data-click', String(event.isTrusted)),
    );
  });
  await ready.focus();
  await expect(ready).toBeFocused();
  await ready.click({ delay: 60 });
  await expect(ready).toHaveAttribute('data-click', 'true');
  await expect.poll(async () => (await trace()).hits).toBe(1);
  expect(await frame.evaluate(() => [origin, typeof RTCPeerConnection])).toEqual([
    'null',
    'undefined',
  ]);
});
