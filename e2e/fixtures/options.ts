import type { test as base, Page } from '@playwright/test';
import { withStartupParams } from '../fixtures';

/**
 * Data-layer options for web e2e specs (L30 §5.12). `transport: 'mock'` keeps the in-page mock
 * Core; `'attach'` adds `?core=attach` so the web build talks to a dev-attach Core
 * (`pnpm dev:core`). `seed` picks the mock Core's fixture set (`?seed=`; `default` or `empty`).
 */
export interface DataLayerOptions {
  transport: 'mock' | 'attach';
  seed: 'default' | 'empty';
}

/** Startup params for the given options; `live` stays whatever the base fixtures set. */
export function dataLayerParams(options: DataLayerOptions): Record<string, string> {
  const params: Record<string, string> = { seed: options.seed };
  if (options.transport === 'attach') params['core'] = 'attach';
  return params;
}

/** Extends any Playwright `test` with the data-layer options, applied to every `page.goto`. */
export function withDataLayerOptions<T extends typeof base>(test: T) {
  return test.extend<DataLayerOptions>({
    transport: ['mock', { option: true }],
    seed: ['default', { option: true }],
    page: async ({ page, transport, seed }, use) => {
      const goto = page.goto.bind(page);
      page.goto = ((url: string, options?: Parameters<Page['goto']>[1]) =>
        goto(
          withStartupParams(url, dataLayerParams({ transport, seed })),
          options,
        )) as Page['goto'];
      await use(page);
    },
  });
}
