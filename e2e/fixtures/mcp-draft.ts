import { expect, type Locator, type Page } from '@playwright/test';

interface Selection {
  server: string;
  prompt: string;
  resource: string;
  topicRequired: boolean;
  file: string;
  result: string;
}

export async function prepareMcpDraft(page: Page, box: Locator, selection: Selection) {
  await box.fill('Review');
  const dialog = page.getByRole('dialog', { name: 'From MCP' });
  async function pick(name: string) {
    await page.getByRole('button', { name: 'Add files and more' }).press('Enter');
    const choice = page.getByRole('menuitem', { name: 'From MCP' });
    await expect(choice).toBeVisible();
    await choice.click();
    await dialog.getByRole('button', { name: selection.server, exact: true }).click();
    await dialog.getByRole('button', { name, exact: true }).click();
  }
  await pick(selection.prompt);
  const insert = dialog.getByRole('button', { name: 'Insert into draft' });
  await expect(insert).toBeEnabled({ enabled: !selection.topicRequired });
  await dialog.getByRole('textbox', { name: /topic/ }).fill('shipments');
  await insert.click();
  const draft = 'Review\n' + selection.result;
  await expect(box).toHaveValue(draft);
  await pick(selection.resource);
  await expect(dialog).toBeHidden();
  const remove = page.getByRole('button', { name: 'Remove ' + selection.file, exact: true });
  await expect(remove).toBeVisible();
  await expect(box).toBeEditable();
  await expect(box).toHaveValue(draft);
  return remove;
}
