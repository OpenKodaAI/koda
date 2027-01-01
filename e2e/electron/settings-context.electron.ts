import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { test } from './desktop';
import { mainWindow, rpc, supervisor } from './launch';

async function navigate(page: Page, section: string) {
  await page.evaluate((section) => {
    window.location.hash = '#/settings/' + section;
  }, section);
}
function photoCounts(dir: string) {
  const db = new Database(join(dir, 'koda.db'), { readonly: true, fileMustExist: true });
  try {
    return db
      .prepare(
        `select
      (select count(*) from uploads_pending) pending,
      (select count(*) from blobs where mime='image/png') pngs,
      (select count(*) from idempotency_keys where procedure='uploads.cancel') cancellations,
      (select count(*) from blob_refs where owner_kind='avatar') avatars,
      (select count(*) from blob_derivatives where kind='display-image') previews`,
      )
      .get();
  } finally {
    db.close();
  }
}

/** The buttons of a setting, without the mark that explains it (R5783) and a box to check. */
const actions = (setting: Locator) =>
  setting.locator('button:not([data-info-tip]):not([role="checkbox"])');

test.describe('Local settings in disposable workspaces', () => {
  test.describe.configure({ mode: 'serial' });
  test('L26 AC 26: saves and removes a profile photo through the native grant picker', async ({
    desktop,
  }) => {
    const file = join(desktop.homeDir, 'profile.png');
    await sharp({ create: { width: 40, height: 60, channels: 3, background: 'red' } })
      .png()
      .toFile(file);
    const app = await desktop.launch();
    const page = await mainWindow(app);
    await expect(page).toHaveURL(/#\/welcome/, { timeout: 15000 });
    // Simulate just the OS chooser. Main still creates the single-use grant for the renderer.
    const picked = await app.evaluateHandle(({ dialog }, path) => {
      let selected = false;
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        selected = true;
        dialog.showOpenDialog = original;
        return { canceled: false, filePaths: [path] };
      };
      return () => selected;
    }, file);
    await navigate(page, 'profile');
    const field = page.locator('#local-name');
    await field.fill('Profile test');
    await field.press('Enter');
    await expect
      .poll(async () => (await rpc<{ name: string }>(app, 'profile.get')).name)
      .toBe('Profile test');
    const epoch = (await supervisor(app)).coreEpoch;
    const photo = page.locator('[data-setting="profilePhoto"]');
    const preview = photo.locator('img');
    const statuses: number[] = [];
    let failed = false;
    page.on('response', (response) => {
      if (response.url().startsWith('koda-blob:')) statuses.push(response.status());
    });
    page.on('requestfailed', (request) => {
      if (request.url().startsWith('koda-blob:')) failed = true;
    });
    const verify = async () => {
      await expect(preview).toHaveAttribute('src', /^koda-blob:\/\//, {
        timeout: 15000,
      });
      await expect(preview).toBeVisible();
      await expect(preview).toHaveJSProperty('naturalWidth', 512);
      await expect(preview).toHaveJSProperty('naturalHeight', 512);
    };
    const saved = async () => !!(await rpc<{ avatarUrl?: string }>(app, 'profile.get')).avatarUrl;
    try {
      await actions(photo).first().click();
      await verify();
      expect(await picked.evaluate((read) => read())).toBe(true);
      expect(await saved()).toBe(true);
      expect((await supervisor(app)).coreEpoch).toBe(epoch);
      await page.reload();
      await expect(page).toHaveURL(/#\/welcome/, { timeout: 15000 });
      await navigate(page, 'profile');
      await expect(field).toHaveValue('Profile test');
      await verify();
    } catch (cause) {
      const stages = {
        picked: await picked.evaluate((read) => read()),
        restarted: (await supervisor(app)).coreEpoch !== epoch,
        saved: await saved(),
        refs: photoCounts(desktop.dataDir),
        statuses,
        failed,
        alerts: await photo.getByRole('alert').count(),
        buttons: await actions(photo).count(),
        busy: await photo.getByRole('status').count(),
      };
      throw new Error('Profile photo stages ' + JSON.stringify(stages), { cause });
    } finally {
      await picked.dispose();
    }
    await actions(photo).last().click();
    await expect(photo.locator('img')).toHaveCount(0);
    expect((await rpc<{ avatarUrl?: string }>(app, 'profile.get')).avatarUrl).toBeUndefined();
  });
  test('L26 AC 19: Escape keeps both offline assets unrequested, even across route changes', async ({
    desktop,
  }) => {
    const app = await desktop.launch();
    const page = await mainWindow(app);
    await expect(page).toHaveURL(/#\/welcome/, { timeout: 15000 });
    await navigate(page, 'memory');
    for (const [id, host] of [
      ['localSearch', 'huggingface.co'],
      ['ocr', 'raw.githubusercontent.com'],
    ] as const) {
      const row = page.locator('[data-setting="' + id + '"]');
      await actions(row).click();
      await expect(page.getByRole('dialog')).toContainText(host);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(actions(row)).toBeFocused();
    }
    await navigate(page, 'privacy');
    await expect(page.locator('[data-setting="dataFolder"]')).toBeVisible();
    expect(await rpc(app, 'memory.embeddingStatus')).toMatchObject({
      download: 'not-asked',
      mode: 'text-only',
      assets: { e5: { received: 0, downloading: false }, ocr: { received: 0, downloading: false } },
    });
  });
  test('waits for a real recount and confirms clearing only agent caches', async ({ desktop }) => {
    const app = await desktop.launch();
    const page = await mainWindow(app);
    await expect(page).toHaveURL(/#\/welcome/, { timeout: 15000 });
    await navigate(page, 'privacy');
    await page.getByRole('button', { name: /^(Maintenance|Manutenção)$/ }).click();
    await actions(page.locator('[data-setting="recountStorage"]')).click();
    await expect(page.getByText(/Storage recounted|Armazenamento recalculado/)).toBeVisible({
      timeout: 15000,
    });
    const row = page.locator('[data-setting="clearCache"]');
    await actions(row).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /Clear agent caches|Limpar caches dos agentes/ })
      .click();
    await expect(row.getByRole('status')).toContainText(/Freed|Espaço liberado/);
  });
  test('stages a selected workspace export privately and discards the review without changing the team', async ({
    desktop,
  }) => {
    const app = await desktop.launch();
    const page = await mainWindow(app);
    await expect(page).toHaveURL(/#\/welcome/, { timeout: 15000 });
    await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
    await rpc(app, 'onboarding.complete', {
      skipped: true,
      idempotencyKey: '01JM0CK00000000000000E2E11',
    });
    await rpc(app, 'onboarding.createTeam', {
      starters: [{ id: 'lead', name: 'Iris', role: 'Reviewer' }],
      idempotencyKey: '01JM0CK00000000000000E2E14',
    });
    await navigate(page, 'privacy');
    const archive = join(desktop.homeDir, 'workspace.koda.zip');
    const dialogs = await app.evaluateHandle(({ dialog }, path) => {
      const save = dialog.showSaveDialog;
      const confirm = dialog.showMessageBox;
      const open = dialog.showOpenDialog;
      let prompted = false;
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = save;
        return { canceled: false, filePath: path };
      };
      dialog.showMessageBox = async (
        ...args: [Electron.MessageBoxOptions] | [Electron.BaseWindow, Electron.MessageBoxOptions]
      ) => {
        dialog.showMessageBox = confirm;
        const prompt = args.length === 1 ? args[0] : args[1];
        prompted = ['Export all your data?', 'Exportar todos os seus dados?'].includes(
          prompt.message,
        );
        return { response: prompted ? 0 : 1, checkboxChecked: false };
      };
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = open;
        return { canceled: false, filePaths: [path] };
      };
      return {
        prompted: () => prompted,
        restore: () => {
          dialog.showSaveDialog = save;
          dialog.showMessageBox = confirm;
          dialog.showOpenDialog = open;
        },
      };
    }, archive);
    try {
      await actions(page.locator('[data-setting="exportData"]')).click();
      await expect(page.getByText(/Your data is ready|Seus dados estão prontos/)).toBeVisible({
        timeout: 15000,
      });
      expect(await dialogs.evaluate((probe) => probe.prompted())).toBe(true);
      const add = page.locator('[data-setting="addAgents"]');
      await actions(add).last().click();
      const select = page.getByRole('dialog');
      const iris = select.getByRole('checkbox', { name: 'Iris' });
      await expect(iris).not.toBeChecked();
      await iris.check();
      await select.getByRole('button', { name: /Prepare reviews|Preparar revisões/ }).click();
      const review = page.getByRole('dialog', {
        name: /Review before importing|Revise antes de importar/,
      });
      await expect(review).toBeVisible({ timeout: 15000 });
      const other = await rpc<{ items: unknown[] }>(app, 'agents.importReviews');
      expect(other.items).toHaveLength(0);
      await review.getByRole('button', { name: /^Cancel(ar)?$/ }).click();
      await expect(review).toHaveCount(0);
      await expect(actions(add).last()).toBeEnabled();
      await expect(actions(add)).toHaveCount(1);
      const team = await rpc<{ items: unknown[] }>(app, 'agents.list');
      expect(team.items).toHaveLength(1);
    } finally {
      await dialogs.evaluate((probe) => probe.restore());
      await dialogs.dispose();
    }
  });
});
