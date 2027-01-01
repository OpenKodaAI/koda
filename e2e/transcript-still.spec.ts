import { expect, test } from './fixtures';

/**
 * The transcript draws only the rows near the view (L27 §5.2 B9). What it puts in the place of the
 * others changes the height of the list, so a frame with an old height would move the view, draw
 * other rows and begin again (R5723).
 */
for (const reducedMotion of ['reduce', 'no-preference'] as const)
  test(`the rows of a chat rest when nothing happens (${reducedMotion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/?live=off#/chat/dm-nova');
    await expect(page.locator('[data-row]').last()).toBeVisible();
    const changes = () =>
      page.evaluate(async () => {
        const list = document.querySelector('[data-row]')?.parentElement;
        const seen = new Set<string>();
        for (let frame = 0; frame < 60; frame += 1) {
          await new Promise(requestAnimationFrame);
          const heights = [...(list?.children ?? [])].map((row) => row.getBoundingClientRect());
          seen.add(heights.map(({ height }) => Math.round(height)).join(' '));
        }
        return seen.size;
      });
    // The first looks may still find a picture or a font that arrives.
    await expect.poll(changes, { timeout: 15_000 }).toBe(1);
    await page.locator('[data-row]').first().scrollIntoViewIfNeeded();
    await expect.poll(changes, { timeout: 15_000 }).toBe(1);
  });
