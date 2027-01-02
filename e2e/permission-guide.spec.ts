import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { GuideAct, GuideBridge, GuideView } from '@koda/contracts/desktop-ipc';
import { expect, test, type Page } from '@playwright/test';
import { paneOf } from '../src/main/permissions/panes';
import { GUIDE_WIDTH } from '../src/main/permissions/placement';
import { viewOf, type Look, type Scene } from '../src/main/permissions/view';
import { blockingViolations } from './axe';

/** The window beside the settings of macOS, with the views that main sends (`docs/spec/16`). */
declare global {
  interface Window {
    kodaGuide?: GuideBridge;
    told: { acts: GuideAct[]; heights: number[] };
    say(view: GuideView): void;
  }
}

const svg = readFileSync(resolve('src/renderer/src/assets/koda.svg')).toString('base64');
const look: Look = {
  locale: 'en',
  theme: 'dark',
  still: true,
  side: 'left',
  bundle: { path: '/Applications/Koda.app', name: 'Koda', place: 'installed' },
  icon: `data:image/svg+xml;base64,${svg}`,
};
const ask = (
  kind: 'accessibility' | 'screen' | 'microphone',
  version: string,
  more = {},
): Scene => ({
  ...{ phase: 'ask', kind, stale: false, watched: true, at: 1, of: 1 },
  pane: paneOf(kind, version, 'dev.koda.app'),
  ...more,
});
const scenes: Record<string, Scene> = {
  drag: ask('accessibility', '26.1', { of: 2 }),
  'drag-2': ask('screen', '26.1', { at: 2, of: 2 }),
  'add-override': ask('accessibility', '27.3', { of: 2 }),
  'add-screen': ask('screen', '27.3', { at: 2, of: 2 }),
  stale: ask('accessibility', '27.3', { stale: true, watched: false }),
  switch: ask('microphone', '26.1'),
  given: { phase: 'given', kind: 'accessibility', at: 1, of: 2 },
  'given-last': { phase: 'given', kind: 'screen', at: 2, of: 2 },
  restart: { phase: 'restart' },
  'move-image': { phase: 'move', place: 'image' },
  'move-copy': { phase: 'move', place: 'copy' },
};

async function open(page: Page, view: GuideView) {
  await page.addInitScript((first) => {
    window.told = { acts: [], heights: [] };
    window.kodaGuide = {
      onView(listener) {
        window.say = listener;
        listener(first);
        return () => undefined;
      },
      act: (act) => void window.told.acts.push(act),
      height: (px) => void window.told.heights.push(px),
    };
  }, view);
  await page.goto('/guide.html');
  await expect(page.getByRole('heading', { name: view.title })).toBeVisible();
}
const told = (page: Page) => page.evaluate(() => window.told);

test.use({ viewport: { width: GUIDE_WIDTH, height: 620 } });

const shots = process.env['KODA_SHOTS'];
for (const [name, scene] of Object.entries(scenes))
  test(`${name} fits the window in both themes and languages`, async ({ page }) => {
    await open(page, viewOf({ phase: 'restart' }, look));
    for (const locale of ['en', 'pt-BR'] as const)
      for (const theme of ['dark', 'light'] as const) {
        const side = name === 'drag-2' ? 'right' : 'left';
        const view = viewOf(scene, { ...look, locale, theme, side });
        await page.evaluate((next) => window.say(next), view);
        await expect(page.getByRole('heading', { name: view.title })).toBeVisible();
        await expect(page.getByRole('button')).toHaveCount(view.buttons.length + 1);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide).toBeLessThanOrEqual(GUIDE_WIDTH);
        expect((await told(page)).heights.at(-1)).toBeLessThanOrEqual(600);
        // What lies behind a see-through window: any desktop.
        if (shots) {
          mkdirSync(shots, { recursive: true });
          const content = 'html { background: linear-gradient(#5b7fa6, #b9a78f) !important }';
          await page.addStyleTag({ content });
          await page.screenshot({ path: join(shots, `${name}.${locale}.${theme}.png`) });
        }
        expect(await blockingViolations(page), `${locale} ${theme}`).toEqual([]);
      }
  });

test('the app can be dragged, and each button says its word', async ({ page }) => {
  await open(page, viewOf(scenes['drag'] as Scene, look));
  const app = await page.getByTestId('guide-app').boundingBox();
  if (!app) throw new Error('there is no app to drag');
  await page.mouse.move(app.x + 30, app.y + 30);
  await page.mouse.down();
  await page.mouse.move(app.x - 30, app.y + 30, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await told(page)).acts).toEqual(['drag']);
  await page.getByRole('button', { name: 'Show in Finder' }).click();
  await page.getByRole('button', { name: 'Open System Settings' }).click();
  await page.getByRole('button', { name: 'Skip' }).click();
  await page.keyboard.press('Escape');
  expect((await told(page)).acts).toEqual(['drag', 'finder', 'settings', 'skip', 'close']);
});
