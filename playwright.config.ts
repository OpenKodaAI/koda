import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { CHROMIUM_ARGS } from './e2e/pwa/phone';

/** Cloud sandboxes ship a pre-installed Chromium; everywhere else Playwright's own is used. */
const sandboxChromium = '/opt/pw-browsers/chromium';
const executablePath = existsSync(sandboxChromium) ? sandboxChromium : undefined;

/** `pnpm e2e:pwa` starts a real Core for each test and needs no web build next to it. */
const phoneOnly = process.argv.includes('--project=pwa');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath },
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'e2e',
      testMatch: /.*\.spec\.ts/,
      testIgnore: [/screenshots\.spec\.ts/, /e2e\/(?:pwa|core-flows)\//],
    },
    { name: 'screenshots', testMatch: /screenshots\.spec\.ts/ },
    {
      // The app of the phone (L24 §9): the bundle of `pnpm build:pwa` against a real headless Core.
      name: 'pwa',
      testDir: './e2e/pwa',
      testMatch: /.*\.spec\.ts/,
      timeout: 60_000,
      use: {
        ...devices['iPhone 13'],
        defaultBrowserType: 'chromium',
        // The small Chromium for tests refuses every page notifications, whatever a test grants.
        channel: 'chromium',
        reducedMotion: 'reduce',
        launchOptions: { executablePath, args: CHROMIUM_ARGS },
      },
    },
  ],
  tsconfig: './tsconfig.node.json',
  webServer: phoneOnly
    ? undefined
    : {
        command: 'pnpm build:web && pnpm preview:web',
        url: 'http://localhost:4173',
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
      },
});
