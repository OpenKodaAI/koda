import type { BrowserType } from 'playwright-core';
import { browserProgram } from './launch-args';
import { registerBrowser } from './process';

/**
 * Starts a new engine once and reads its version (L23 §5.1), before it takes the place of the old
 * one. It gets an empty profile of its own and a proxy that nobody serves, so it reaches nothing.
 */
export async function startsOnce(
  executablePath: string,
  deps: Omit<Parameters<typeof registerBrowser>[1], 'executablePath'> & {
    chromium(): Promise<BrowserType>;
    env(headless: boolean): Record<string, string>;
    /** Tests only. */
    chromiumSandbox?: boolean;
    disclaim?: string | undefined;
  },
): Promise<boolean> {
  const chromium = await deps.chromium();
  const browser = await chromium.launch({
    ...browserProgram(executablePath, deps.env(true), deps.disclaim),
    headless: true,
    chromiumSandbox: deps.chromiumSandbox ?? true,
    proxy: { server: 'http://127.0.0.1:9', bypass: '<-loopback>' },
    args: ['--disable-quic'],
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  let child: Awaited<ReturnType<typeof registerBrowser>> | undefined;
  try {
    child = await registerBrowser(browser, { ...deps, executablePath });
    return /^\d+(?:\.\d+)+$/.test(browser.version());
  } finally {
    await browser.close().catch(() => child?.kill());
    child?.ended();
  }
}
