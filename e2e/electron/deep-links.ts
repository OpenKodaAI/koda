import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { DesktopScenario } from './desktop';
import { rpc, supervisor } from './launch';

export function observeLinks(app: ElectronApplication) {
  return app.evaluateHandle(({ BrowserWindow, shell }) => {
    const main = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith('app://koda/'),
    );
    if (!main) throw new Error('missing main window');
    const saved = shell.openExternal;
    const opened: string[] = [];
    let prevented: string | null = null;
    shell.openExternal = async (url) => {
      opened.push(url);
    };
    // Observe the installed handler first. Keep the test offline even if it loses the guard.
    const observe = (event: Electron.Event<Electron.WebContentsWillNavigateEventParams>) => {
      if (event.defaultPrevented) prevented = event.url;
      event.preventDefault();
    };
    main.webContents.on('will-navigate', observe);
    return {
      result: () => ({ opened, prevented, windows: BrowserWindow.getAllWindows().length }),
      restore() {
        main.webContents.off('will-navigate', observe);
        shell.openExternal = saved;
      },
    };
  });
}

export async function chatTargets(app: ElectronApplication, conversationId: string, id: string) {
  await expect.poll(() => rpc(app, 'runs.get', { id })).toMatchObject({ state: 'completed' });
  const { sessionId } = await rpc<{ sessionId: string }>(app, 'runs.get', { id });
  const { items } = await rpc<{ items: { id: string }[] }>(app, 'messages.list', {
    conversationId,
  });
  const message = items[0];
  if (!message) throw new Error('Expected a saved conversation message');
  const route = '/chat/' + conversationId;
  return {
    route,
    message: route + '?message=' + message.id,
    session: route + '?session=' + sessionId,
  };
}

function openUrl(app: ElectronApplication, url: string) {
  // The OS would deliver this event on macOS. Never change this machine's protocol handler.
  return app.evaluate(({ app }, target) => {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    app.emit('open-url', event, target);
    return event.defaultPrevented;
  }, url);
}

export async function verifyDeepLinks(
  app: ElectronApplication,
  page: Page,
  desktop: DesktopScenario,
  links: Awaited<ReturnType<typeof chatTargets>>,
) {
  const hash = () => new URL(page.url()).hash;
  await expect
    .poll(hash, { message: 'The first process receives the message URL' })
    .toBe('#' + links.message);
  await expect(page.getByText('make this conversation linkable')).toBeInViewport();
  const before = await supervisor(app);
  await page.evaluate(() => {
    document.documentElement.dataset.initialDocument = 'yes';
  });
  await desktop.launchAgain(['koda:/' + links.session]);
  await expect
    .poll(hash, { message: 'The second process selects the session' })
    .toBe('#' + links.session);
  await expect(page.getByRole('button', { name: 'Back to conversation' })).toBeVisible();
  await expect(page.getByPlaceholder(/^Message Rhea/)).toHaveCount(0);
  await expect(page.getByRole('log').getByText('A saved reply.', { exact: true })).toBeVisible();
  expect(await openUrl(app, 'koda:/' + links.route)).toBe(true);
  await expect
    .poll(hash, { message: 'open-url returns to the conversation' })
    .toBe('#' + links.route);

  await expect(page.getByPlaceholder(/^Message Rhea/)).toBeVisible();
  await openUrl(app, 'koda:/' + links.session + '&action=delete');
  // On Windows Electron itself ends a start that has anything after a link, with -1.
  await desktop.launchAgain(
    ['koda://run/delete', 'koda:/' + links.message + '#/settings'],
    process.platform === 'win32' ? 0xffff_ffff : 0,
  );
  await expect(page.locator('html')).toHaveAttribute('data-initial-document', 'yes');
  expect(hash()).toBe('#' + links.route);
  expect(await supervisor(app)).toEqual(before);
  expect(app.windows()).toHaveLength(1);
}

export async function verifyRenderedLinks(
  app: ElectronApplication,
  page: Page,
  links: Awaited<ReturnType<typeof chatTargets>>,
) {
  const { route } = links;
  expect(await openUrl(app, 'koda:/' + links.session)).toBe(true);
  await expect(page.getByRole('button', { name: 'Back to conversation' })).toBeVisible();
  const probe = await observeLinks(app);
  try {
    await page.getByRole('link', { name: 'Current conversation' }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe('#' + route);
    await expect(page.getByPlaceholder(/^Message Rhea/)).toBeVisible();
    await page.getByRole('button', { name: 'https://shown.test', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Check the destination' });
    await expect(review.getByText('https://actual.test/path')).toBeVisible();
    const state = () => probe.evaluate((p) => p.result());
    expect(await state()).toEqual({ opened: [], prevented: null, windows: 1 });
    await review.getByRole('link', { name: 'Open link' }).click();
    await expect
      .poll(state)
      .toEqual({ opened: ['https://actual.test/path'], prevented: null, windows: 1 });
    expect(new URL(page.url()).hash).toBe('#' + route);
  } finally {
    await probe.evaluate((p) => p.restore());
    await probe.dispose();
  }
}
