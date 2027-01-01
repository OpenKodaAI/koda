import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

/** Cloud sandboxes ship a pre-installed Chromium; everywhere else Playwright's own is used. */
const sandboxChromium = '/opt/pw-browsers/chromium';
const executablePath = existsSync(sandboxChromium) ? sandboxChromium : undefined;

/** `pnpm e2e:core-flows`: each of the two workers starts a Core and a dev server (L28 AC 21). */
export default defineConfig({
  testDir: '.',
  globalSetup: './global-setup.ts',
  outputDir: '../../test-results/core-flows',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  workers: 2,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath },
    reducedMotion: 'reduce',
  },
  tsconfig: '../../tsconfig.node.json',
});
