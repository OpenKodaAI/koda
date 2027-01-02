import { hex, mac } from '../test/fixtures/frame-material';
import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/**
 * The translucent frame (ADR 0211). Only a system draws the material, so a page says here that it has
 * one, and a plain colour lies behind it: what the model of the material makes of a wallpaper.
 */
async function over(page: Page, theme: 'dark' | 'light', wallpaper: string) {
  await page.addInitScript(() => {
    window.koda = {
      ...{ platform: 'darwin', frameMaterial: true },
      ...{ requestPort: () => undefined, quit: () => undefined, setLook: () => undefined },
    };
  });
  await page.addInitScript(
    (color) => {
      const style = document.createElement('style');
      style.textContent = `html { background: ${color} }`;
      document.addEventListener('DOMContentLoaded', () => document.head.append(style));
    },
    `rgb(${mac(theme, hex(wallpaper)).join(' ')})`,
  );
}
const frame = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g)?.[3] ?? '1');

for (const theme of ['dark', 'light'] as const)
  for (const wallpaper of ['#ffffff', '#000000'])
    test(`R5873: every word passes AA on the ${theme} frame over ${wallpaper}`, async ({
      page,
    }) => {
      await over(page, theme, wallpaper);
      await page.goto(`/?theme=${theme}#/chat`);
      await expect(page.getByRole('contentinfo')).toBeVisible();
      expect(Number(await frame(page))).toBeLessThan(0.8);
      expect(await blockingViolations(page)).toEqual([]);
    });

test('R5871: the frame is solid when the system asks for it, or the person does', async ({
  page,
}) => {
  await over(page, 'dark', '#ffffff');
  await page.goto('/?theme=dark#/settings/appearance');
  const choice = page.getByRole('switch', { name: 'Translucent frame' });
  await expect(choice).toBeChecked();
  expect(Number(await frame(page))).toBeLessThan(0.8);

  // While the app runs, without a reload.
  const system = await page.context().newCDPSession(page);
  const ask = (value: string) =>
    system.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value }],
    });
  await ask('reduce');
  await expect.poll(() => frame(page)).toBe('1');
  await ask('');
  await expect.poll(() => frame(page)).not.toBe('1');

  await choice.click();
  await expect.poll(() => frame(page)).toBe('1');
});

test('R5871: a browser has the solid frame and no switch for it', async ({ page }) => {
  await page.goto('/#/settings/appearance');
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Translucent frame' })).toHaveCount(0);
  expect(await frame(page)).toBe('1');
});
