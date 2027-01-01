import { test as base, type Page } from '@playwright/test';
import { withDataLayerOptions } from './fixtures/options';

export { expect, type Page } from '@playwright/test';

/**
 * Adds startup params to an app URL such as `/#/tasks` or `/?theme=light#/agents`, keeping any
 * the URL already sets (so a spec can still opt in with `?live=on`).
 */
export function withStartupParams(url: string, params: Record<string, string>): string {
  const hash = url.indexOf('#');
  const head = hash === -1 ? url : url.slice(0, hash);
  const tail = hash === -1 ? '' : url.slice(hash);
  const query = head.indexOf('?');
  const path = query === -1 ? head : head.slice(0, query);
  const search = new URLSearchParams(query === -1 ? '' : head.slice(query + 1));
  for (const [key, value] of Object.entries(params)) if (!search.has(key)) search.set(key, value);
  const joined = search.toString();
  return `${path || '/'}${joined ? `?${joined}` : ''}${tail}`;
}

interface Options {
  /**
   * The activity simulator (agents walking through work on their own). Off by default so specs
   * see stored moods and nothing moves under them; `test.use({ live: 'on' })` turns it on.
   */
  live: 'on' | 'off';
}

/**
 * Playwright's `test`, with every `page.goto` loading the app with the simulator off by default and
 * the data-layer options of L30 §5.12 (`transport`, `seed`; `test.use({ seed: 'empty' })`).
 */
export const test = withDataLayerOptions(base).extend<Options>({
  live: ['off', { option: true }],
  page: async ({ page, live }, use) => {
    const goto = page.goto.bind(page);
    page.goto = ((url: string, options?: Parameters<Page['goto']>[1]) =>
      goto(withStartupParams(url, { live }), options)) as Page['goto'];
    await use(page);
  },
});
