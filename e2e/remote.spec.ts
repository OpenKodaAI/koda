import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query = '') => page.goto(`/${query}#/settings/remote`);
const TEXT = {
  en: { allow: 'Allow remote access', pair: 'Pair a device', relay: /^Relay/, url: 'Relay URL' },
  'pt-BR': {
    allow: 'Permitir acesso remoto',
    pair: 'Parear dispositivo',
    relay: /^Relay/,
    url: 'URL do relay',
  },
};
/** A phone shows the section alone, so it has to fit without the bar of the sections. */
const tooWide = (page: Page) =>
  page.getByRole('main').evaluate((main) => {
    main.style.width = '390px';
    return main.scrollWidth - main.clientWidth;
  });
/** A dialog of a phone: inside the window, and nothing in it is cut. */
async function fits(page: Page) {
  const dialog = page.getByRole('dialog');
  const box = await dialog.boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
}

async function relay(page: Page, lang: 'en' | 'pt-BR', url: string) {
  const text = TEXT[lang];
  await page.getByRole('radio', { name: text.relay }).click();
  await page.getByRole('textbox', { name: text.url }).fill(url);
  await page.keyboard.press('Enter');
}

test.describe('Settings → Remote access', () => {
  test('a device is paired after its digits were compared', async ({ page }) => {
    await open(page);
    await page.getByRole('switch', { name: 'Allow remote access' }).click();
    await expect(page.getByText('http://localhost:7319')).toBeVisible();
    await page.getByRole('button', { name: 'Pair a device' }).click();
    const code = page.getByRole('img', { name: 'QR code to pair a device' });
    await expect(code).toBeVisible();
    // Dark on light in every theme, or a phone cannot read it.
    await expect(code.locator('rect')).toHaveCSS('fill', 'rgb(255, 255, 255)');
    await expect(code.locator('path')).toHaveCSS('fill', 'rgb(0, 0, 0)');
    const ask = page.getByRole('dialog', { name: 'Is this your device?' });
    await expect(ask.getByText(/^\d{3} \d{3}$/)).toBeVisible({ timeout: 15_000 });
    await ask.getByRole('button', { name: 'Allow' }).click();
    await expect(page.getByRole('listitem', { name: 'Pixel 11' })).toBeVisible();
    await page.getByRole('contentinfo').getByRole('button', { name: 'System' }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: /devices?$/ })).toBeVisible();
  });

  test('a relay that does not know this computer says so and gives its command', async ({
    page,
  }) => {
    await open(page);
    await relay(page, 'en', 'https://closed.example.com');
    await expect(page.getByText(/^koda-relay --room /)).toBeVisible();
    await page.getByRole('switch', { name: 'Allow remote access' }).click();
    await expect(page.getByRole('main').getByText(/does not accept this computer/)).toBeVisible();
  });

  test('webhooks go over the relay once remote access does', async ({ page }) => {
    await open(page);
    await relay(page, 'en', 'https://relay.example.com');
    await page.getByRole('switch', { name: 'Allow remote access' }).click();
    await expect(page.getByRole('button', { name: 'Pair a device' })).toBeEnabled();
    await page.goto('/#/settings/automations');
    const hooks = page.getByRole('switch', { name: 'Receive webhooks through the relay' });
    await hooks.click();
    await expect(hooks).toBeChecked();
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: remote access, a relay and the pairing in ${theme}, ${lang}`, async ({ page }) => {
      const text = TEXT[lang];
      await open(page, `?theme=${theme}&lang=${lang}`);
      await page.getByRole('switch', { name: text.allow }).waitFor();
      expect(await blockingViolations(page)).toEqual([]);
      await relay(page, lang, 'https://relay.example.com');
      await page.getByRole('switch', { name: text.allow }).click();
      await expect(page.getByRole('button', { name: text.pair })).toBeEnabled();
      expect(await blockingViolations(page)).toEqual([]);
      await page.getByRole('button', { name: text.pair }).click();
      await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await expect(page.getByRole('dialog').getByText(/^\d{3} \d{3}$/)).toBeVisible({
        timeout: 15_000,
      });
      expect(await blockingViolations(page)).toEqual([]);
      await fits(page);
      await page.keyboard.press('Escape');
      expect(await tooWide(page)).toBeLessThanOrEqual(0);
    });
