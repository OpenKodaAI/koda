import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { test, type DesktopScenario } from './desktop';
import { mainWindow, rpc, supervisor } from './launch';

const name = 'local-review';
const timeout = { timeout: 15_000 };
const button = (page: Page, label: string) =>
  page.getByRole('button', { name: label, exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
const field = (page: Page, label: string) => dialog(page).getByLabel(label, { exact: true });
const trace = (desktop: DesktopScenario) => {
  const path = join(desktop.homeDir, 'management.trace');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
};
const first = 'start\ninitial\nlist\n';

async function menu(page: Page, label: string) {
  await button(page, 'Actions for ' + name).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}

async function enterMarker(page: Page, desktop: DesktopScenario, prefix: string) {
  const input = field(page, 'Variable 1 value');
  await expect(input).toHaveAttribute('type', 'password');
  // Avoid including the generated value in a failed fill action's call log.
  await input.evaluate((node: HTMLInputElement, value) => {
    node.value = value;
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, desktop.providerKey(prefix));
}

async function draft(page: Page, desktop: DesktopScenario) {
  await button(page, 'Add MCP server').press('Enter');
  await button(page, 'Fill in by hand').click();
  await field(page, 'Name').fill(name);
  await field(page, 'Command').fill(process.execPath);
  await button(page, 'Advanced').click();
  await field(page, 'Working directory').fill(desktop.homeDir);
  await button(page, 'Add argument').click();
  await field(page, 'Argument 1').fill(realpathSync('test/fixtures/mcp-launch/management.mjs'));
  await field(page, 'Variable 1 name').fill('FIXTURE_KEY');
  await enterMarker(page, desktop, 'initial-');
  await button(page, 'Test connection').click();
  await expect(button(page, 'Allow one test')).toBeVisible(timeout);
  expect(
    await field(page, 'Variable 1 value').evaluate((node: HTMLInputElement) => node.value.length),
  ).toBe(0);
  await expect(dialog(page).getByText(/FIXTURE_KEY/)).toBeVisible();
  expect(trace(desktop)).toBe('');
  await desktop.captureRenderer(page);
  await button(page, 'Allow one test').click();
  await expect(dialog(page).getByText(/Connected · .* · 1 tool/)).toBeVisible(timeout);
  expect(trace(desktop)).toBe(first);
  await button(page, 'Add server').click();
  await expect(dialog(page)).toBeHidden(timeout);
}

async function enable(page: Page, desktop: DesktopScenario) {
  await page.getByLabel('Search apps and MCP servers').fill(name);
  await button(page, 'Review').click();
  await button(page, 'Allow this configuration').click();
  await expect(button(page, 'Preview tools')).toBeVisible();
  expect(trace(desktop)).toBe(first);
  await button(page, 'Preview tools').click();
  const tool = dialog(page)
    .getByRole('strong')
    .filter({ hasText: /^inspect$/ });
  await expect(tool).toBeVisible(timeout);
  expect(trace(desktop)).toBe(first.repeat(2));
  await dialog(page).getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(dialog(page).getByText('Approved', { exact: true })).toBeVisible(timeout);
  await expect(tool).toBeVisible();
  const toggle = dialog(page).getByRole('switch', { name: 'Enable' });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
}

async function current(app: ElectronApplication) {
  const { items } = await rpc<Awaited<ReturnType<KodaClient['mcp']['listServers']>>>(
    app,
    'mcp.listServers',
  );
  const server = items.find((s) => s.name === name);
  if (!server) throw new Error('Missing saved server');
  return server;
}

async function openManager(page: Page) {
  await page.evaluate(() => {
    location.hash = '#/integrations';
  });
}

async function launchManager(desktop: DesktopScenario) {
  const app = await desktop.launch();
  const page = await mainWindow(app);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await expect.poll(() => page.url(), timeout).toMatch(/#\/welcome/);
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E01',
  });
  return { app, page };
}

async function approvedServer(desktop: DesktopScenario) {
  const { app, page } = await launchManager(desktop);
  await openManager(page);
  await draft(page, desktop);
  const saved = await current(app);
  expect(saved.enabled).toBe(false);
  expect(saved.attention).toBe('consent');
  expect(saved.env.map(({ key, set }) => [key, set])).toEqual([['FIXTURE_KEY', true]]);
  await enable(page, desktop);
  const active = await current(app);
  expect(active.enabled).toBe(true);
  expect(active.tools).toEqual(['inspect']);
  expect(trace(desktop)).toBe(first.repeat(2));
  return { app, page, saved };
}

test('L15 AC 4, L15 AC 22, L15 AC 43, L28 I2: test, consent, preview and rotate a local server through Secure Forms', async ({
  desktop,
}) => {
  const { app, page, saved } = await approvedServer(desktop);
  // The streaming redactor retains a short final line until the child closes stderr.
  await menu(page, 'Stop');
  await expect(button(page, 'Start ' + name)).toBeVisible();
  await button(page, name + ' log').click();
  await expect(dialog(page).getByText('Fixture discovery complete').first()).toBeVisible(timeout);
  await desktop.captureRenderer(page);
  await page.keyboard.press('Escape');
  await menu(page, 'Edit server');
  await button(page, 'Replace').click();
  await enterMarker(page, desktop, 'rotated-');
  await button(page, 'Save').click();
  await expect(dialog(page)).toBeHidden(timeout);
  const rotated = await current(app);
  expect(rotated.configHash).toBe(saved.configHash);
  expect(rotated.attention).not.toBe('consent');
  await button(page, 'Start ' + name).click();
  await expect.poll(() => trace(desktop), timeout).toContain('start\nrotated\nlist\n');
  await expect.poll(async () => (await current(app)).status, timeout).toBe('running');
  const beforeRestart = trace(desktop);
  await menu(page, 'Restart');
  await expect.poll(() => trace(desktop), timeout).toBe(beforeRestart + 'start\nrotated\nlist\n');
  await expect
    .poll(() => current(app), timeout)
    .toMatchObject({
      id: saved.id,
      status: 'running',
      enabled: true,
      tools: ['inspect'],
    });
  await menu(page, 'Stop');
  await expect(button(page, 'Start ' + name)).toBeVisible();
  await page.reload();
  await page.getByLabel('Search apps and MCP servers').fill(name);
  await menu(page, 'Edit server');
  await expect(button(page, 'Replace')).toBeVisible();
  await desktop.captureRenderer(page);
  await button(page, 'Add argument').click();
  await field(page, 'Argument 2').fill('updated');
  await button(page, 'Save').click();
  await expect(dialog(page)).toBeHidden(timeout);
  await expect(button(page, 'Review')).toBeVisible();
  expect((await current(app)).attention).toBe('consent');
  await expect(rpc(app, 'mcp.start', { id: saved.id })).rejects.toThrow('mcp.consent_required');
  await desktop.captureRenderer(page);
});

async function idleSample(desktop: ElectronApplication, pid: number) {
  return desktop.evaluate(({ app, BrowserWindow }, expected) => {
    if (!BrowserWindow.getAllWindows().some((w) => w.isVisible()))
      throw new Error('No visible window');
    const core = app.getAppMetrics().find((metric) => metric.pid === expected);
    if (!core) throw new Error('Missing Core process');
    return { at: performance.now(), cpu: core.cpu };
  }, pid);
}

async function measureIdle(app: ElectronApplication, windowMs: number, readyMs: number) {
  const { pid } = await supervisor(app);
  if (!pid) throw new Error('Missing supervised Core');
  // Electron reports CPU since the previous sample. Prime only after startup and unlock.
  const start = await idleSample(app, pid);
  await new Promise((resolve) => setTimeout(resolve, 60_000));
  const end = await idleSample(app, pid);
  expect((await supervisor(app)).pid).toBe(pid);
  const durationMs = end.at - start.at;
  expect(durationMs).toBeGreaterThanOrEqual(59_990);
  const from = start.cpu.cumulativeCPUUsage;
  const to = end.cpu.cumulativeCPUUsage;
  const cpuSeconds = from !== undefined && to !== undefined ? to - from : undefined;
  const percent = end.cpu.percentCPUUsage;
  expect(Number.isFinite(percent) && percent >= 0).toBe(true);
  console.warn('Idle Core', JSON.stringify({ windowMs, readyMs, durationMs, percent, cpuSeconds }));
}

test('L15 §8: reopening an approved server stays idle until requested', async ({ desktop }) => {
  const measure = process.env['KODA_MCP_IDLE_PERF'] === '1';
  if (measure) test.setTimeout(120_000);
  const { app, saved } = await approvedServer(desktop);
  await app.close();
  const before = trace(desktop);
  expect(before).toBe(first.repeat(2));
  const start = performance.now();
  const next = await desktop.launch();
  await mainWindow(next);
  const windowMs = performance.now() - start;
  await rpc(next, 'vault.unlock', { passphrase: desktop.passphrase });
  const server = await current(next);
  expect(server).toMatchObject({ id: saved.id, enabled: true, tools: ['inspect'] });
  if (measure) await measureIdle(next, windowMs, performance.now() - start);
  expect(trace(desktop)).toBe(before);
  await rpc(next, 'mcp.start', { id: server.id });
  await expect.poll(() => trace(desktop), timeout).toBe(before + first);
});

test('L15 AC 4: immediately reopening a cleared directory accepts it and still detects a later edit', async ({
  desktop,
}) => {
  const { app, page } = await launchManager(desktop);
  const {
    value: { id, configHash },
  } = await rpc<Awaited<ReturnType<KodaClient['mcp']['createServer']>>>(app, 'mcp.createServer', {
    name,
    scope: { kind: 'workspace' },
    transport: 'stdio',
    launch: { kind: 'binary', command: process.execPath },
    cwd: desktop.homeDir,
  });
  await rpc(app, 'mcp.consent', { id, configHash });
  await openManager(page);
  await page.getByLabel('Search apps and MCP servers').fill(name);
  await menu(page, 'Edit server');
  const input = field(page, 'Working directory');
  await expect(input).toHaveValue(desktop.homeDir);
  await input.fill('');
  await button(page, 'Save').click();
  await expect(dialog(page)).toBeHidden();
  const get = () =>
    rpc<Awaited<ReturnType<KodaClient['mcp']['getServer']>>>(app, 'mcp.getServer', { id });
  const cleared = await get();
  expect(cleared.config.cwd).toBeUndefined();
  await menu(page, 'Edit server');
  // Nothing is set there any more, so the part is closed.
  await button(page, 'Advanced').click();
  await expect(input).toHaveValue('');
  await input.fill('in progress');
  await rpc(app, 'mcp.consent', { id, configHash: cleared.configHash });
  await expect.poll(async () => (await current(app)).attention).not.toBe('consent');
  await expect(input).toHaveValue('in progress');
  await rpc(app, 'mcp.updateServer', { id, patch: { cwd: desktop.homeDir } });
  await expect(dialog(page).getByRole('alert')).toContainText('Configuration changed');
  await expect(button(page, 'Save')).toHaveCount(0);
  expect((await get()).config.cwd).toBe(desktop.homeDir);
});
