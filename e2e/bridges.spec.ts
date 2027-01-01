import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** Connects a bot of the mock Core. No service answers it, so the person gives its name. */
async function connectTelegram(page: Page) {
  await page.goto('/#/integrations?integration=telegram');
  const dialog = page.getByRole('dialog', { name: 'Connect Telegram' });
  await dialog.locator('input[type=password]').first().fill('110201543:made-up-token-of-a-test');
  await dialog.getByRole('button', { name: /^Continue with/ }).click();
  await dialog.getByRole('textbox', { name: 'Account name' }).fill('Acme bot');
  await dialog.getByRole('textbox', { name: 'Handle or email' }).fill('@acme_bot');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const connected = page.getByRole('dialog', { name: 'Telegram is connected' });
  await connected.getByRole('button', { name: 'Nova' }).click();
  await connected.getByRole('button', { name: 'Done' }).click();
}

test.describe('chat with an agent outside Koda', () => {
  test('L18 §9: pairs a person with a code', async ({ page }) => {
    await connectTelegram(page);
    await page.getByRole('searchbox', { name: 'Search apps and MCP servers' }).fill('telegram');
    await page.getByRole('button', { name: 'Telegram', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Telegram', exact: true });
    await expect(drawer).toContainText('Nobody is paired');
    await drawer.getByRole('button', { name: 'Pair a user' }).click();
    const pair = page.getByRole('dialog', { name: 'Pair a user' });
    await pair.getByRole('radio', { name: /This is me/ }).check();
    expect(await blockingViolations(page)).toEqual([]);
    await pair.getByRole('button', { name: 'Make a code' }).click();
    await expect(pair.locator('code')).toContainText(/^\/pair [A-Z2-9]{8}$/);
    await pair.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText(/^\/pair /)).toHaveCount(0);
    expect(await blockingViolations(page)).toEqual([]);
  });
});
