/**
 * The Chromium archives that a release pins (L29 §5.10). `playwright-core` itself says which one it
 * wants on a system, so the addresses change with the package and with nothing else.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { BrowserBuilds } from '../../../src/contracts/browser-builds.ts';

export type BrowserPlatform = keyof BrowserBuilds;

/**
 * The names of Playwright for the systems of L29 §5.6. It has one build for Windows, for x64, and
 * installs it on ARM too, where Windows runs it by emulation (R5287).
 */
const SYSTEMS: readonly { platforms: readonly BrowserPlatform[]; playwright: string }[] = [
  { platforms: ['darwin-x64'], playwright: 'mac15' },
  { platforms: ['darwin-arm64'], playwright: 'mac15-arm64' },
  { platforms: ['linux-x64'], playwright: 'ubuntu24.04-x64' },
  { platforms: ['linux-arm64'], playwright: 'ubuntu24.04-arm64' },
  { platforms: ['win32-x64', 'win32-arm64'], playwright: 'win64' },
];

export interface BrowserArchive {
  /** Every platform that installs it. The first one names the file of the release. */
  platforms: readonly BrowserPlatform[];
  revision: string;
  url: string;
}

/** `root` has `node_modules/playwright-core`. Nothing is downloaded. */
export const browserArchives = (root: string): BrowserArchive[] =>
  SYSTEMS.map(({ platforms, playwright }) => {
    const cli = join(root, 'node_modules/playwright-core/cli.js');
    const { stdout } = spawnSync(
      process.execPath,
      [cli, 'install', '--dry-run', '--no-shell', 'chromium'],
      {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'], PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: playwright },
      },
    );
    const [, revision, url] =
      /\(playwright chromium v(\d+)\)[\s\S]*?Download url:\s+(https:\S+\.zip)/.exec(stdout) ?? [];
    if (!revision || !url) throw new Error('playwright-core names no Chromium for ' + playwright);
    return { platforms, revision, url };
  });

export const browserFile = ({ platforms, revision }: BrowserArchive) =>
  `browser-chromium-${revision}-${String(platforms[0])}.zip`;
