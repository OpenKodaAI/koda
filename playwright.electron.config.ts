import { defineConfig } from '@playwright/test';

/**
 * Electron smoke tests against the built app (`out/`), run by `pnpm e2e:electron`. On Linux CI
 * run under `xvfb-run -a`. No web server: the app serves its renderer from `app://koda`.
 */
export default defineConfig({
  testDir: './e2e/electron',
  testMatch: /.*\.electron\.ts/,
  outputDir: 'test-results-electron',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: [['list']],
});
