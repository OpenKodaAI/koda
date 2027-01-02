import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query = '') => page.goto(`/${query}#/inbox`);
const row = (page: Page, name: RegExp) =>
  page.getByRole('main').getByRole('list').getByRole('button', { name }).first();
const preview = (page: Page) => page.getByRole('article');

test.describe('inbox on the Core', () => {
  test('14-inbox: a decision is answered with one of its options, and Undo takes it back', async ({
    page,
  }) => {
    await open(page);
    await row(page, /Ship the pricing page/).click();
    await preview(page)
      .getByRole('button', { name: /^Allow once/ })
      .click();
    await expect(preview(page).getByRole('status')).toContainText('You chose Allow once');
    await preview(page).getByRole('button', { name: 'Undo' }).click();
    await page.keyboard.press('2');
    await expect(preview(page).getByRole('status')).toContainText('You chose Deny');
    // The answer goes out when the window closes, and the request leaves the inbox.
    await expect(preview(page).getByRole('button', { name: 'Undo' })).toHaveCount(0, {
      timeout: 10_000,
    });
    await page.getByRole('tab', { name: /Needs you/ }).click();
    await expect(row(page, /wait for you before Koda/)).toBeVisible();
    await expect(row(page, /Ship the pricing page/)).toHaveCount(0);
  });

  test('L25 AC 34: the held changes of a task are sent from here', async ({ page }) => {
    await open(page);
    await row(page, /wait for you before Koda/).click();
    await preview(page).getByRole('button', { name: 'Send all' }).click();
    await expect(preview(page).getByRole('status')).toContainText('Done: Send all');
    await preview(page).getByRole('button', { name: 'Open task' }).click();
    await expect(page.getByRole('dialog', { name: /^KODA-|^[A-Z]+-/ })).toBeVisible();
  });

  test('L25 AC 34: a worker that a host asked for while it was away runs when the person says so', async ({
    page,
  }) => {
    await open(page);
    await row(page, /asked for a worker while it was offline/).click();
    await preview(page).getByRole('button', { name: 'Run it now' }).click();
    await expect(preview(page).getByRole('status')).toContainText('Done: Run it now');
  });

  test('14-inbox: snooze takes an item away, and Undo brings it back', async ({ page }) => {
    await open(page);
    await page.getByRole('tab', { name: /Mentions/ }).click();
    const first = page.getByRole('main').locator('[data-inbox-row]').first();
    const name = (await first.locator('.truncate').first().textContent()) ?? '';
    await first.click();
    const toolbar = page.getByRole('main').getByRole('button', { name: 'Snooze until tomorrow' });
    await toolbar.last().click();
    await expect(page.getByText(/^Snoozed until /)).toBeVisible();
    await expect(page.locator('[data-inbox-row]', { hasText: name })).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('[data-inbox-row]', { hasText: name })).toBeVisible();
  });

  test('14-inbox: mark all as read leaves what still waits', async ({ page }) => {
    await open(page);
    await page.getByRole('tab', { name: /Finished/ }).click();
    await page.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(page.getByText("You're all caught up")).toBeVisible();
    await page.getByRole('button', { name: 'Show earlier' }).click();
    await expect(page.locator('[data-inbox-row]').first()).toBeVisible();
    await page.getByRole('tab', { name: /^All/ }).click();
    await page.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(row(page, /Ship the pricing page/)).toBeVisible();
  });

  test('L25 §3.2: Clear takes the earlier entries away, and nothing else', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('heading', { name: 'Earlier' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear earlier items' }).click();
    await expect(page.getByRole('heading', { name: 'Earlier' })).toHaveCount(0);
    await expect(row(page, /Ship the pricing page/)).toBeVisible();
  });
});

test.describe('an empty workspace', () => {
  test.use({ seed: 'empty' });
  test('14-inbox: is all caught up', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Skip' }).click();
    await page
      .getByRole('navigation', { name: 'Workspace' })
      .getByRole('button', { name: /Inbox/ })
      .click();
    await expect(page.getByText("You're all caught up")).toBeVisible();
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'])
    test(`axe: inbox in ${theme}, ${lang}`, async ({ page }) => {
      await open(page, `?theme=${theme}&lang=${lang}`);
      await expect(preview(page)).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      // A change that a host kept, with its actions.
      await row(page, lang === 'en' ? /A change from / : /Uma alteração de /).click();
      await expect(preview(page).getByText('task_update')).toHaveCount(0);
      expect(await blockingViolations(page)).toEqual([]);
    });
