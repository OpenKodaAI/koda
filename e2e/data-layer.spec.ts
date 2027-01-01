import { expect, test } from './fixtures';

/** The renderer data layer against the mock Core (L30 §5.12). */
test.describe('data layer', () => {
  test('L30 AC 14: a Core that does not come back shows the reconnecting banner', async ({
    page,
  }) => {
    await page.goto('/?fail=core#/home');
    // The banner waits 1 s before it shows, so a quick reconnect never flashes it.
    await expect(
      page.getByRole('status').filter({ hasText: 'Reconnecting to Koda…' }),
    ).toBeVisible();
  });

  test('L20 AC 15: retrying a GitHub workflow clears its saved explanation', async ({ page }) => {
    await page.goto('/#/code/acme-web/pipelines/pipe-1');
    const main = page.getByRole('main').first();
    const saved = main.getByRole('button', { name: 'View saved explanation' });
    await saved.click();
    const explanation = main.getByText('explains the failure', { exact: true });
    await expect(explanation).toBeVisible();
    const retry = main.getByRole('button', { name: 'Re-run failed', exact: true });
    await retry.click();
    await expect(main.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(retry).toBeDisabled();
    await expect(explanation).toHaveCount(0);
    await expect(saved).toHaveCount(0);
  });

  test('without ?fail=core no banner shows', async ({ page }) => {
    await page.goto('/#/home');
    await expect(page.getByRole('main').first()).toBeVisible();
    await expect(page.getByText('Reconnecting to Koda…')).toHaveCount(0);
  });

  test('a first run opens onboarding and Skip leaves it', async ({ page }) => {
    await page.goto('/?seed=empty#/home');
    await expect(page).toHaveURL(/#\/welcome$/);
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect(page).not.toHaveURL(/#\/welcome$/);
  });
});
