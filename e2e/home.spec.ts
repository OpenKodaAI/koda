import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const workspace = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });

test.describe('home on the Core', () => {
  test('15-home: a task closed on the board leaves the summary', async ({ page }) => {
    await page.goto('/#/home');
    const row = page.getByRole('main').getByRole('link', { name: /KODA-/ }).first();
    const href = await row.getAttribute('href');
    await row.click();
    const drawer = page.getByRole('dialog', { name: /^KODA-/ });
    const status = drawer.getByRole('button', { name: /^Status: / });
    await status.click();
    await page.getByRole('option', { name: /^Done/ }).click();
    await expect(status).toContainText('Done');
    // Escape belongs to the list while it closes.
    await expect(page.getByRole('option')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await workspace(page).getByRole('button', { name: 'Home' }).click();
    await expect(page.getByRole('main').getByRole('link', { name: /KODA-/ }).first()).toBeVisible();
    await expect(
      page.getByRole('main').locator(`a[href$="${href?.replace(/^#/, '')}"]`),
    ).toHaveCount(0);
  });

  test('15-home: an agent opens its direct chat', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('main').getByRole('link', { name: /^Sage/ }).click();
    await expect(page.getByRole('main')).toContainText('Sage');
    await expect(page.getByText('not found')).toHaveCount(0);
  });

  test('15-home: a read that fails offers another try', async ({ page }) => {
    await page.goto('/?fail=tasks.counts#/home');
    const alert = page.getByRole('main').getByRole('alert');
    await expect(alert).toContainText('The summary could not load.');
    await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

test.describe('an empty workspace', () => {
  test.use({ seed: 'empty' });
  test('15-home: says what will appear', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Skip' }).click();
    await workspace(page).getByRole('button', { name: 'Home' }).click();
    await expect(page.getByRole('main')).toContainText('No tasks yet');
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'])
    test(`axe: home in ${theme}, ${lang}`, async ({ page }) => {
      await page.goto(`/?theme=${theme}&lang=${lang}#/home`);
      await expect(
        page.getByRole('main').getByRole('link', { name: /KODA-/ }).first(),
      ).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
    });
