import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect } from '@playwright/test';
import { test } from './desktop';
import type { BrowserWindow } from 'electron';
import { coreRuns, mainWindow, supervisor } from './launch';

/**
 * L01 §4.1 and §5.5 against the real app: five Core crashes within 120 s restart it in safe mode,
 * and quitting drains the Core so the data dir records a clean shutdown and the lock is released.
 */
function lastShutdown(dataDir: string): string | undefined {
  const db = new Database(join(dataDir, 'koda.db'), { readonly: true });
  try {
    const value = db
      .prepare("select value from kernel_meta where key = 'boot.lastShutdown'")
      .pluck()
      .get();
    return typeof value === 'string' ? value : undefined;
  } finally {
    db.close();
  }
}

test('L01 AC 1: launching a second desktop focuses the first window and exits within one second', async ({
  desktop,
}) => {
  const app = await desktop.launch();
  try {
    const window = await app.browserWindow(await mainWindow(app));
    await coreRuns(app);
    const before = await supervisor(app);
    const state = () =>
      window.evaluate((w: BrowserWindow) => ({
        visible: w.isVisible(),
        focused: w.isFocused(),
      }));
    await expect.poll(state).toMatchObject({ visible: true });
    await window.evaluate((w: BrowserWindow) => w.hide());
    await expect.poll(state).toEqual({ visible: false, focused: false });

    await desktop.launchAgain();
    await expect.poll(state).toEqual({ visible: true, focused: true });
    expect(await supervisor(app)).toEqual(before);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test('L01 AC 5: five Core crashes within 120 s restart it in safe mode', async ({ desktop }) => {
  test.setTimeout(120_000);
  const app = await desktop.launch();
  try {
    await app.firstWindow();
    for (let crash = 1; crash <= 5; crash++) {
      await expect
        .poll(async () => (await supervisor(app)).state, { timeout: 30_000 })
        .toMatch(/^(running|safe-running)$/);
      const { pid } = await supervisor(app);
      process.kill(pid ?? -1, 'SIGKILL');
      await expect
        .poll(async () => (await supervisor(app)).coreEpoch, { timeout: 30_000 })
        .toBe(crash + 1);
    }
    await expect
      .poll(async () => (await supervisor(app)).state, { timeout: 30_000 })
      .toBe('safe-running');
  } finally {
    await app.close();
  }
});

test('quitting drains the Core: a clean shutdown is recorded and the lock released', async ({
  desktop,
}) => {
  const app = await desktop.launch();
  const { dataDir } = desktop;
  await app.firstWindow();
  await expect.poll(async () => (await supervisor(app)).state, { timeout: 30_000 }).toBe('running');
  expect(existsSync(join(dataDir, 'koda.lock.json'))).toBe(true);
  await app.close();
  expect(existsSync(join(dataDir, 'koda.lock.json'))).toBe(false);
  expect(lastShutdown(dataDir)).toContain('clean');
});

test('L01 §5.1: the driver observes the initial document before renderer navigation', async ({
  desktop,
}) => {
  let attached: Awaited<ReturnType<typeof mainWindow>> | undefined;
  const app = await desktop.launch({
    observeInitial: (page) => {
      attached = page;
    },
  });
  expect(attached).toBeDefined();
  expect(await mainWindow(app)).toBe(attached);
  expect(await app.evaluate(() => 'kodaFirstNavigation' in globalThis)).toBe(false);
});
