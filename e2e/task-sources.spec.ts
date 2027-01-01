import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query = '') => page.goto(`/${query}#/settings/tasks`);
const EDIT = { en: 'Edit Acme web', 'pt-BR': 'Editar Acme web' };

test.describe('Settings → Tasks → Sources', () => {
  test('L17 §5.10.5: Koda writes to a tracker only after its risk is stated', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: EDIT.en }).click();
    const dialog = page.getByRole('dialog', { name: 'Acme web' });
    await dialog.getByRole('switch', { name: 'Sync both ways' }).click();
    await page
      .getByRole('dialog', { name: 'Stop syncing both ways?' })
      .getByRole('button', { name: 'Stop' })
      .click();
    await expect(dialog.getByRole('switch', { name: 'Sync both ways' })).not.toBeChecked();
    await dialog.getByRole('switch', { name: 'Sync both ways' }).click();
    const risk = page.getByRole('dialog', { name: 'Let Koda change Acme web?' });
    await expect(risk).toContainText('including changes that agents make');
    await risk.getByRole('button', { name: 'Sync both ways' }).click();
    await expect(dialog.getByRole('switch', { name: 'Sync both ways' })).toBeChecked();
  });

  test('L17 §4.5: a source pauses, resumes and is removed', async ({ page }) => {
    await open(page);
    const menu = page.getByRole('button', { name: 'Actions of Acme web' });
    await menu.click();
    await page.getByRole('menuitem', { name: 'Pause' }).click();
    await expect(page.getByText('You paused it.')).toBeVisible();
    await menu.click();
    await page.getByRole('menuitem', { name: 'Resume' }).click();
    await expect(page.getByText('You paused it.')).toHaveCount(0);
    await menu.click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    const confirm = page.getByRole('dialog', { name: 'Remove Acme web?' });
    await expect(confirm).toContainText('3 changes that were not sent are dropped.');
    await confirm.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('No team or project is linked yet.')).toBeVisible();
  });

  test('a list that fails says why and offers another try', async ({ page }) => {
    await open(page, '?fail=taskSources.list');
    const alert = page.getByRole('main').getByRole('alert');
    // The query tries again by itself first, for some four seconds.
    await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 15_000 });
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: task sources in ${theme}, ${lang}`, async ({ page }) => {
      await open(page, `?theme=${theme}&lang=${lang}`);
      await page.getByRole('button', { name: EDIT[lang] }).click();
      await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Todo' })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
    });
