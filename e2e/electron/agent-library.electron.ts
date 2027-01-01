import { expect } from '@playwright/test';
import { test } from './desktop';
import { mainWindow, rpc } from './launch';

test('L11 agent memory pins survive a renderer reload and the editor can reopen history', async ({
  desktop,
}) => {
  const app = await desktop.launch();
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E01',
  });
  const { value } = await rpc<{ value: { id: string }[] }>(app, 'onboarding.createTeam', {
    starters: [{ id: 'lead', name: 'Iris', role: 'Reviewer' }],
    idempotencyKey: '01JM0CK00000000000000E2E04',
  });
  const agentId = value[0]!.id;
  await page.reload();
  await page.evaluate((id) => {
    window.location.hash = '#/agents/' + id + '?section=memory';
  }, agentId);
  await page.getByRole('button', { name: 'Add memory', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Trip preferences');
  await dialog.getByRole('textbox', { name: 'What to remember' }).fill('Prefer rail travel.');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  const row = page.getByRole('listitem').filter({ hasText: 'Trip preferences' });
  await row.hover();
  await row.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Unpin' })).toBeAttached();
  await page.reload();
  await expect(row.getByRole('button', { name: 'Unpin' })).toBeAttached();
  await row.hover();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(dialog.getByText('History', { exact: true })).toBeVisible();
  const counts = await rpc<{ pinned: number }>(app, 'memory.counts', { agentId });
  expect(counts.pinned).toBe(1);
});

test('L13 knowledge shows manifest consent before ingesting and keeps source controls after reload', async ({
  desktop,
}) => {
  const app = await desktop.launch();
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E01',
  });
  const { value } = await rpc<{ value: { id: string }[] }>(app, 'onboarding.createTeam', {
    starters: [{ id: 'lead', name: 'Iris', role: 'Reviewer' }],
    idempotencyKey: '01JM0CK00000000000000E2E04',
  });
  const agentId = value[0]!.id;
  const status = async () =>
    (
      await rpc<{
        assets: { ocr: { bytes: number; ready: boolean; downloading: boolean; received: number } };
      }>(app, 'memory.embeddingStatus', {})
    ).assets.ocr;
  const before = await status();
  expect(before.ready).toBe(false);
  expect(before.bytes).toBeGreaterThan(0);
  await page.reload();
  await page.evaluate((id) => {
    window.location.hash = '#/agents/' + id + '?section=knowledge';
  }, agentId);
  const picker = page.locator('input[type="file"][multiple]').first();
  await picker.setInputFiles({
    name: 'ocr-scan.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from([255, 216, 255]),
  });
  const selection = page.getByRole('dialog', { name: 'Read files' });
  await expect(selection.getByRole('button', { name: 'Add files' })).toBeDisabled();
  await selection.getByRole('combobox', { name: 'Read text in images' }).click();
  await page.getByRole('option', { name: 'On this computer' }).click();
  await selection.getByRole('button', { name: 'Download text recognition' }).click();
  const ask = page.getByRole('dialog', { name: 'Download text recognition' });
  await expect(ask).toContainText('raw.githubusercontent.com');
  await expect(ask).toContainText(before.bytes.toLocaleString('en'));
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await selection.getByRole('button', { name: 'Cancel' }).click();
  expect(await status()).toEqual(before);
  expect(await rpc(app, 'knowledge.list', { agentId })).toEqual([]);
  await picker.setInputFiles({
    name: 'interview.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('An ordinary text document for retrieval.'),
  });
  await selection.getByRole('button', { name: 'Add files' }).click();
  await expect(selection).toHaveCount(0);
  const documents = page.getByRole('button', { name: 'Documents', exact: true });
  await expect(documents).toBeVisible();
  await expect(page.getByText('interview.txt', { exact: true }).first()).toBeVisible();
  await page.reload();
  await documents.click();
  await expect(page.getByRole('dialog', { name: 'interview.txt' })).toContainText(
    'Read text in images',
  );
  expect(await rpc(app, 'knowledge.list', { agentId })).toMatchObject([
    { name: 'interview.txt', readImages: 'off', transcribeMedia: false },
  ]);
  expect(await status()).toEqual(before);
});
