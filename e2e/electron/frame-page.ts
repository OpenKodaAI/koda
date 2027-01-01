import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { DesktopScenario } from './desktop';
import { rpc } from './launch';

export async function prepareArtifactOutput(app: ElectronApplication, desktop: DesktopScenario) {
  const team = await rpc<{ value: { id: string; storage: { outputDir: string } }[] }>(
    app,
    'onboarding.createTeam',
    {
      idempotencyKey: '01JM0CK00000000000000E2E01',
      starters: [{ id: 'lead', name: 'Frame', role: 'Helper' }],
    },
  );
  const lead = team.value[0];
  if (!lead) throw new Error('Missing starter');
  const dir = lead.storage.outputDir;
  expect(dir.startsWith(desktop.homeDir + sep)).toBe(true);
  await mkdir(dir, { recursive: true });
  expect((await realpath(dir)).startsWith(desktop.homeDir + sep)).toBe(true);
  return { agentId: lead.id, dir };
}

export async function trackPage(app: ElectronApplication, desktop: DesktopScenario) {
  const { agentId, dir } = await prepareArtifactOutput(app, desktop);
  const entry = 'frame example.html';
  await writeFile(join(dir, 'widget.css'), '#ready{color:rgb(17, 34, 51)}');
  await writeFile(
    join(dir, 'widget.js'),
    'document.getElementById("ready").textContent="Snapshot"',
  );
  const markup =
    '<!doctype html><link rel="dns-prefetch" href="//dns.frames.test"><link rel="preconnect" href="https://preconnect.frames.test"><link href="widget.css" rel="stylesheet"><p id="ready">Initial</p><script src="widget.js"></script>';
  await writeFile(join(dir, entry), markup);
  const { value } = await rpc<{ value: { id: string } }>(app, 'artifacts.track', {
    agentId,
    path: entry,
  });
  return { id: value.id, dir, agentId };
}

export async function verifyConcurrentPages(page: Page, agentId: string, id: string, dir: string) {
  const viewers = page.locator('iframe[src^="koda-artifact:"]');
  const first = await viewers.elementHandle();
  await first.evaluate((iframe) => iframe.setAttribute('data-first-view', ''));
  const before = page.frameLocator('[data-first-view]').getByLabel('Draft');
  await expect(before).toHaveCSS('color', 'rgb(15, 30, 45)');
  await before.fill('Retained edit');
  await writeFile(join(dir, 'page.css'), 'input{color:rgb(65, 80, 95)}');

  // Only the renderer clock advances. The composed Core test expires the actual registry.
  await page.clock.setFixedTime((await page.evaluate(() => Date.now())) + 11 * 60_000);
  await page.evaluate(
    (route) => {
      location.hash = route;
    },
    '#/agents/' + agentId + '?section=artifacts&artifact=' + id,
  );
  await expect.poll(() => viewers.count()).toBe(2);
  const next = page.locator('iframe[src^="koda-artifact:"]:not([data-first-view])');
  expect(
    await next.evaluate(
      (iframe, old) => iframe.getAttribute('src') !== old.getAttribute('src'),
      first,
    ),
  ).toBe(true);
  await expect(next.contentFrame().getByLabel('Draft')).toHaveCSS('color', 'rgb(65, 80, 95)');
  await expect(before).toHaveCSS('color', 'rgb(15, 30, 45)');
  await expect(before).toHaveValue('Retained edit');
}
