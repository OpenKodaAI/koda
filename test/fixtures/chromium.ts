import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

/**
 * The Chromium that the tests of computer use drive: the one of a container, or the one that
 * `pnpm exec playwright install chromium` put on this machine. Without it these tests are skipped.
 * The CI installs it everywhere and sets KODA_REQUIRE_CHROMIUM, so there a skip is a failure.
 */
const OF_THE_CONTAINER = '/opt/pw-browsers/chromium';

export const CHROMIUM = existsSync(OF_THE_CONTAINER) ? OF_THE_CONTAINER : chromium.executablePath();
export const hasChromium = existsSync(CHROMIUM);

if (!hasChromium && process.env['KODA_REQUIRE_CHROMIUM'] === '1')
  throw new Error(`KODA_REQUIRE_CHROMIUM=1, but there is no browser at ${CHROMIUM}`);

/**
 * A composed test Core says that it runs on Linux and gets the browser as a small shell program, so
 * its tests need Linux. Those of the engine and the tools run on every system.
 */
export const hasPlacedChromium = hasChromium && process.platform === 'linux';
