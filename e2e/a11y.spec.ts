import { blockingViolations } from './axe';
import { expect, test } from './fixtures';
import { routes } from './routes';

/**
 * axe-core on every route in both themes and in pt-BR, with no rules disabled. Serious and critical
 * violations fail; minor and moderate ones are left to design review.
 */

type Theme = 'dark' | 'light';

/** Dark and light in English, plus one pt-BR pass: longer copy and translated names. */
const passes: { theme: Theme; lang?: string; label: string }[] = [
  { theme: 'dark', label: 'dark' },
  { theme: 'light', label: 'light' },
  { theme: 'dark', lang: 'pt-BR', label: 'dark, pt-BR' },
];

for (const { theme, lang, label } of passes) {
  for (const route of routes) {
    test(`${route.name} (${label}) has no serious a11y violations`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.goto(`/?theme=${theme}${lang ? `&lang=${lang}` : ''}#${route.path}`);
      await expect(page.locator('#root')).not.toBeEmpty();
      await page.waitForLoadState('networkidle');
      expect(await blockingViolations(page)).toEqual([]);
    });
  }
}
