import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** The status bar on the mock Core (L22 §9, docs/spec/03-statusbar.md). */
const bar = (page: Page) => page.getByRole('contentinfo', { name: 'Status bar' });
/** What runs on this computer stands behind one button. */
async function system(page: Page, name: RegExp) {
  const button = bar(page).getByRole('button', { name: 'System', exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  return { button, item: page.getByRole('dialog').getByRole('button', { name }) };
}

test.describe('status bar', () => {
  test('gives the parts of memory, and closes from the keyboard', async ({ page }) => {
    await page.goto('/#/home');
    const memory = await system(page, /^Memory/);
    await memory.item.press('Enter');
    const popover = page.getByRole('dialog');
    await expect(popover.getByText('Interface')).toBeVisible();
    await expect(popover.getByText('Largest processes')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(memory.button).toBeFocused();
  });

  test('says what was synced, and syncs when asked', async ({ page }) => {
    await page.goto('/#/home');
    await (await system(page, /^Sync/)).item.click();
    const popover = page.getByRole('dialog');
    await expect(popover.getByText('Pull requests and checks')).toBeVisible();
    await popover.getByRole('button', { name: 'Sync now' }).click();
    await expect(popover.getByRole('alert')).toHaveCount(0);
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('keeps the API price of subscription work apart from the bill of today', async ({
    page,
  }) => {
    // Just after midnight the day of the demo has no work yet.
    await page.clock.setFixedTime(new Date().setHours(12, 0, 0, 0));
    await page.goto('/#/home');
    await bar(page).getByRole('button', { name: /tok/ }).click();
    const popover = page.getByRole('dialog');
    await expect(popover.getByText('Today so far')).toBeVisible();
    await expect(popover.getByText(/^(≥ )?\D*[\d.,]+.* at API prices \(estimate\)$/)).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('nothing overlaps or wraps at 960 px', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 700 });
    await page.goto('/#/home');
    await expect(bar(page).getByRole('button').first()).toBeVisible();
    const boxes = await bar(page)
      .getByRole('button')
      .evaluateAll((items) =>
        items
          .filter((item) => item.checkVisibility() && !item.closest('[aria-hidden=true]'))
          .map((item) => item.getBoundingClientRect())
          .map(({ left, right, height }) => ({ left, right, height }))
          .sort((a, b) => a.left - b.left),
      );
    for (const [index, box] of boxes.entries()) {
      // The places of the navigation are 32 px; none is a second line.
      expect(box.height).toBeLessThanOrEqual(32);
      expect(box.right).toBeLessThanOrEqual(960);
      expect(box.left).toBeGreaterThanOrEqual((boxes[index - 1]?.right ?? 0) - 0.5);
    }
  });
});

test.describe('status bar of a new workspace', () => {
  test.use({ seed: 'empty' });

  test('has no usage chip, and a day without work costs nothing', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect(bar(page).getByRole('button', { name: /usage/ })).toHaveCount(0);
    await expect(bar(page).getByRole('button', { name: /tok/ })).toContainText('$0.00');
    expect(await blockingViolations(page)).toEqual([]);
  });
});
