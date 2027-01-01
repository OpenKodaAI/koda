import { expect, test } from './fixtures';
import { routes } from './routes';

for (const route of routes) {
  test(`${route.name} renders without errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`${message.text()} (${message.location().url})`);
    });

    await page.goto(`/#${route.path}`);
    await expect(page.locator('#root')).not.toBeEmpty();
    await page.waitForLoadState('networkidle');

    expect(errors).toEqual([]);
    // An address that nobody serves ends at Home, where every check of this list would pass.
    const shown = new URL(page.url()).hash.slice(1);
    if (route.path !== '/home') expect(shown).not.toMatch(/^\/home/);
  });
}
