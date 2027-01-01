import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'vite';
import { FRAME_PAGE_CSP } from '../src/core/remote/headers';
import { test, expect } from './fixtures';

// The web fixture uses the shipped renderer and bridge without a relay or a device login.
async function bundle() {
  const result = await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: { '@koda/contracts': resolve('src/contracts'), '@': resolve('src/renderer/src') },
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      lib: { entry: resolve('e2e/fixtures/paired-app.jsx'), formats: ['iife'], name: 'PairedApp' },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!output || !('output' in output) || output.output[0]?.type !== 'chunk')
    throw new Error('Missing paired fixture');
  return output.output[0].code;
}

test('L15 AC 18: paired srcdoc blocks data egress and spends one real gesture', async ({
  page,
}) => {
  const code = await bundle();
  let attempts = 0;
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).pathname === '/paired')
      return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    attempts++;
    return route.abort();
  });
  await page.goto('/paired');
  await page.addScriptTag({ content: code });
  const child = page.locator('iframe');
  await expect(child).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(child).toHaveAttribute('srcdoc', /^<meta http-equiv="Content-Security-Policy"/);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('button')).toHaveText('Ready');
  await expect(frame.locator('output')).toHaveText('blocked');
  expect(attempts).toBe(0);
  await frame.locator('button').evaluate((button) => (button as HTMLElement).click());
  await expect(frame.locator('output')).toHaveText('refused');
  await frame.locator('button').click();
  await expect(page.locator('main')).toHaveAttribute('data-calls', '1');
  await expect(frame.locator('output')).toHaveText('accepted');
});

test('L15 AC 18: the app of a phone hands the same words through its static page', async ({
  page,
}) => {
  const code = await bundle();
  let attempts = 0;
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/paired')
      return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    if (pathname === '/frame.html')
      return route.fulfill({
        contentType: 'text/html',
        headers: { 'Content-Security-Policy': FRAME_PAGE_CSP },
        body: readFileSync(resolve('src/renderer/pwa/frame.html')),
      });
    attempts++;
    return route.abort();
  });
  await page.goto('/paired?phone');
  await page.addScriptTag({ content: code });
  await expect(page.locator('iframe')).toHaveAttribute('src', './frame.html');
  const frame = page.frameLocator('iframe').frameLocator('iframe');
  await expect(frame.locator('button')).toHaveText('Ready');
  await expect(frame.locator('output')).toHaveText('blocked');
  expect(attempts).toBe(0);
  await frame.locator('button').evaluate((button) => (button as HTMLElement).click());
  await expect(frame.locator('output')).toHaveText('refused');
  await frame.locator('button').click();
  await expect(page.locator('main')).toHaveAttribute('data-calls', '1');
  await expect(frame.locator('output')).toHaveText('accepted');
});
