import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { BrowserType } from 'playwright-core';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { registerIsolated } from '../tools/isolated';

/**
 * The library is loaded at the first use, so the start of the Core does not pay for it. It learns how
 * the Core reads a page before it gives a browser.
 */
let loaded: Promise<BrowserType> | undefined;
export const loadChromium = (): Promise<BrowserType> =>
  (loaded ??= import('playwright-core').then(async (library) => {
    await registerIsolated(library.selectors);
    return library.chromium;
  }));

const Browsers = z.object({
  browsers: z.array(z.object({ name: z.string(), revision: z.string().regex(/^\d{1,8}$/) })),
});

/** The Chromium that this `playwright-core` drives. It is read from its file, without loading it. */
export function pinnedRevision(): string {
  const manifest = createRequire(import.meta.url).resolve('playwright-core/package.json');
  const file = join(dirname(manifest), 'browsers.json');
  const { browsers } = Browsers.parse(JSON.parse(readFileSync(file, 'utf8')));
  const found = browsers.find(({ name }) => name === 'chromium');
  if (!found) throw new KodaError('core.internal', { detail: 'no chromium in browsers.json' });
  return found.revision;
}
