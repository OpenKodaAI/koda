import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query = '', section = 'safety') =>
  page.goto(`/${query}#/settings/${section}`);
const CONFIRM = {
  en: 'Confirm rule: Run npm run build',
  'pt-BR': 'Confirmar regra: Executar npm run build',
};
const USE = {
  en: 'Use rule: Run npm run build',
  'pt-BR': 'Usar regra: Executar npm run build',
};

test.describe('Settings → Permissions & safety', () => {
  test('L09 §5.7: a rule from another device works once it is confirmed here', async ({ page }) => {
    await open(page);
    await expect(page.getByText('It allows nothing until you confirm it here.')).toBeVisible();
    await page.getByRole('button', { name: CONFIRM.en }).click();
    await expect(page.getByRole('switch', { name: USE.en })).toBeChecked();
    await expect(page.getByText('It allows nothing until you confirm it here.')).toHaveCount(0);
  });

  test('a rule is added with the keyboard and deleted again', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Add rule' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New rule' });
    await dialog.getByRole('textbox', { name: 'Command' }).fill('git push');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('switch', { name: 'Use rule: Run git push' })).toBeChecked();
    await page.getByRole('button', { name: 'Actions of rule: Run git push' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page
      .getByRole('dialog', { name: 'Delete this rule?' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(page.getByRole('switch', { name: 'Use rule: Run git push' })).toHaveCount(0);
  });

  test('a list that fails says why and offers another try', async ({ page }) => {
    await open(page, '?fail=guardrails.rules');
    const alert = page.getByRole('main').getByRole('alert').first();
    // The query tries again by itself first, for some four seconds.
    await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 15_000 });
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: permissions, a rule and agents in ${theme}, ${lang}`, async ({ page }) => {
      const query = `?theme=${theme}&lang=${lang}`;
      await open(page, query);
      await page.getByRole('button', { name: CONFIRM[lang] }).waitFor();
      expect(await blockingViolations(page)).toEqual([]);
      await page.getByRole('button', { name: CONFIRM[lang] }).click();
      await page
        .getByRole('switch', { name: USE[lang] })
        .locator('xpath=ancestor::*[@data-rule]')
        .getByRole('button')
        .first()
        .click();
      await expect(page.getByRole('dialog').getByRole('textbox')).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await open(page, query, 'agents');
      // The limits are folded (R5775).
      const folded = page.getByRole('main').locator('h3 button[aria-expanded=false]');
      await folded.last().waitFor();
      while ((await folded.count()) > 0) await folded.first().click();
      await page.getByRole('textbox').nth(2).waitFor();
      expect(await blockingViolations(page)).toEqual([]);
    });
