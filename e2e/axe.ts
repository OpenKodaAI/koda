import AxeBuilder from '@axe-core/playwright';
import type { Page } from './fixtures';

/** @axe-core/playwright types `page` against its own Playwright copy; the runtime object is the same. */
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

/**
 * Waits for entrance animations to end. axe reads colours mid-fade as low contrast, which on a
 * slow machine fails pages that are fine once they have settled.
 */
async function settle(page: Page) {
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return animation.playState !== 'running' || end === Infinity;
    }),
  );
  await page.waitForTimeout(300);
}

/** The serious and critical violations of the page as it is now, with no rule disabled. */
export async function blockingViolations(page: Page) {
  await settle(page);
  const { violations } = await new AxeBuilder({ page: page as unknown as AxePage })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({
      rule: v.id,
      impact: v.impact,
      targets: v.nodes.slice(0, 5).map((n) => n.target.join(' ')),
    }));
}
