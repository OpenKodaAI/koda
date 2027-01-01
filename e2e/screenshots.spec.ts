import { test } from './fixtures';
import { routes } from './routes';

/**
 * Captures every route for human (or agent) visual review.
 * Narrow the run with ONLY=tasks,reports and THEMES=dark.
 */
const only = process.env['ONLY']?.split(',');
const themes = (process.env['THEMES'] ?? 'dark,light').split(',');
const lang = process.env['LANG_UI'] ?? 'en';

for (const theme of themes) {
  for (const route of routes) {
    if (only && !only.some((name) => route.name.includes(name))) continue;
    test(`${route.name} (${theme})`, async ({ page }) => {
      await page.goto(`/?theme=${theme}&lang=${lang}&platform=mac#${route.path}`);
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(350);
      await page.screenshot({
        path: `e2e/__screenshots__/${lang === 'en' ? theme : `${theme}-${lang}`}/${route.name}.png`,
        fullPage: route.name === 'design-system',
      });
    });
  }
}
