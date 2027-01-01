import { readFile } from 'node:fs/promises';
import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** Reports on the mock Core (L21 §9, docs/spec/12-reports.md): its ledger answers every number. */
const main = (page: Page) => page.getByRole('main').first();

test.describe('Reports', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/#/reports');
    await expect(main(page).getByRole('region', { name: 'Billed', exact: true })).toBeVisible();
  });

  test('keeps the two kinds of money apart', async ({ page }) => {
    const billed = main(page).getByRole('region', { name: 'Billed', exact: true });
    await expect(billed.getByText(/^(≥ )?\$[\d,]+/).first()).toBeVisible();
    await expect(
      billed.getByText(/^(≥ )?\D*[\d.,]+.* at API prices \(estimate\)$/).first(),
    ).toBeVisible();
    await main(page).getByRole('tab', { name: 'Models' }).click();
    await expect(main(page).getByRole('columnheader', { name: /^Billed/ })).toBeVisible();
    await expect(main(page).getByRole('columnheader', { name: /^API price/ })).toBeVisible();
  });

  test('pages the sessions and opens the steps of one from the keyboard', async ({ page }) => {
    await main(page).getByRole('tab', { name: 'Sessions' }).click();
    const rows = main(page).getByRole('row');
    await expect(rows.nth(1)).toBeVisible();
    const before = await rows.count();
    await main(page).getByRole('button', { name: 'Show more' }).click();
    await expect.poll(() => rows.count()).toBeGreaterThan(before);
    await main(page).getByRole('radio', { name: 'Stopped' }).click();
    await expect(main(page).getByRole('radio', { name: 'Stopped' })).toBeChecked();
    await main(page).getByRole('radio', { name: 'All' }).click();
    await rows.nth(1).focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText(/^Steps · \d+$/)).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('sets the budget of the month, and turns it off', async ({ page }) => {
    await main(page).getByRole('button', { name: 'Set budget' }).click();
    const dialog = page.getByRole('dialog', { name: 'Monthly budget' });
    await dialog.getByLabel('Limit').fill('321');
    expect(await blockingViolations(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      main(page)
        .getByText(/of \$321/)
        .first(),
    ).toBeVisible();
    await main(page).getByRole('button', { name: 'Set budget' }).click();
    await dialog.getByRole('button', { name: 'Turn off' }).click();
    await expect(main(page).getByText('No monthly budget is set.')).toBeVisible();
  });

  test('exports one line for each call', async ({ page }) => {
    await page.getByRole('button', { name: 'Export' }).click();
    const waiting = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Export as CSV' }).click();
    const file = await waiting;
    expect(file.suggestedFilename()).toBe('koda-usage-30d.csv');
    const lines = (await readFile(await file.path(), 'utf8')).trim().split(/\r?\n/);
    expect(lines[0]).toContain('billed_usd');
    expect(lines.length).toBeGreaterThan(10);
  });

  for (const tab of ['Models', 'Agents', 'Limits'])
    test(`the ${tab} tab has no serious a11y violations`, async ({ page }) => {
      await main(page).getByRole('tab', { name: tab }).click();
      await expect(main(page).getByRole('tab', { name: tab })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(await blockingViolations(page)).toEqual([]);
    });
});

test.describe('Reports of a new workspace', () => {
  test.use({ seed: 'empty' });

  test('says that there is no usage, and no amount', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.goto('/#/reports');
    await expect(main(page).getByText('No usage in this period')).toBeVisible();
    await expect(main(page).getByText(/\$/)).toHaveCount(0);
    expect(await blockingViolations(page)).toEqual([]);
  });
});
