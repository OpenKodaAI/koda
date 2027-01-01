import { blockingViolations } from './axe';
import { expect, test } from './fixtures';

test.describe('channels and workers on the Core', () => {
  test('R4108: creates a channel with two agents, changes its lead and removes one', async ({
    page,
  }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Create', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'New channel' }).click();
    const dialog = page.getByRole('dialog', { name: 'New channel' });
    await dialog.getByRole('textbox', { name: 'Channel name' }).fill('Pricing Launch');
    await dialog.getByRole('checkbox', { name: 'Nova' }).click();
    await dialog.getByRole('checkbox', { name: 'Pixel' }).click();
    expect(await blockingViolations(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: '#pricing-launch', level: 1 })).toBeVisible();

    await page.getByRole('button', { name: 'Actions for Pixel' }).click();
    await page.getByRole('menuitem', { name: 'Make lead' }).click();
    await expect(page.getByRole('button', { name: 'Actions for Pixel' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Actions for Nova' }).click();
    await page.getByRole('menuitem', { name: 'Remove from channel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove from channel' }).click();
    await expect(page.getByRole('button', { name: 'Actions for Nova' })).toHaveCount(0);
  });

  test('L19 §5.7: stops and continues a worker, then opens its record', async ({ page }) => {
    await page.goto('/#/chat/s-eu-promo');
    const menu = page.getByRole('button', { name: 'Actions for promo-tests' }).last();
    await menu.click();
    await page.getByRole('menuitem', { name: 'Stop' }).click();
    await menu.click();
    await page.getByRole('menuitem', { name: 'Continue' }).click();
    const dialog = page.getByRole('dialog', { name: 'Continue promo-tests' });
    await dialog.getByRole('textbox').fill('Skip the B2C rows');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('link', { name: 'Open worker promo-tests' }).last().click();
    await expect(page.getByText('This is the record of a worker.')).toBeVisible();
    await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
    expect(await blockingViolations(page)).toEqual([]);
    await page.getByRole('link', { name: /^Back to/ }).click();
    await expect(page).toHaveURL(/s-eu-promo/);
  });

  test('L25 §5.8: finds a message of the conversation', async ({ page }) => {
    await page.goto('/?lang=pt-BR&theme=dark#/chat/launch');
    await page.getByRole('button', { name: 'Buscar na conversa' }).click();
    await page.getByRole('searchbox').last().fill('Friday');
    await expect(page.locator('mark').first()).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });
});
