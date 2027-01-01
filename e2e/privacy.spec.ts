import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query = '') => page.goto(`/${query}#/settings/privacy`);
const TEXT = {
  en: {
    ...{ reports: 'Send crash reports', cancel: 'Cancel', data: 'Also delete my Koda data' },
    ...{ export: 'Export…', remove: 'Remove Koda', hosts: 'Koda on your hosts' },
  },
  'pt-BR': {
    ...{ reports: 'Enviar relatórios de falha', cancel: 'Cancelar' },
    ...{ data: 'Excluir também meus dados do Koda', export: 'Exportar…' },
    ...{ remove: 'Remover o Koda', hosts: 'O Koda nos seus hosts' },
  },
} as const;

test.describe('Settings → Privacy & data', () => {
  test('L29 AC 16: with the keyboard, the reports go on only after what they say', async ({
    page,
  }) => {
    await open(page);
    const button = page.getByRole('switch', { name: TEXT.en.reports });
    await expect(button).not.toBeChecked();
    await button.focus();
    await page.keyboard.press('Space');
    const dialog = page.getByRole('dialog', { name: 'Send crash reports?' });
    await expect(dialog.getByText('"core.internal"')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(button).not.toBeChecked();
    await expect(button).toBeFocused();
    await page.keyboard.press('Space');
    await dialog.getByRole('button', { name: 'Send crash reports' }).press('Enter');
    await expect(button).toBeChecked();
    await expect(page.getByText('There is no address yet.', { exact: false })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('switch', { name: TEXT.en.reports })).toBeVisible();
  });

  test('L29 AC 20: the removal says what stays on each host, and that a browser cannot do it', async ({
    page,
  }) => {
    await open(page);
    await page.getByRole('button', { name: TEXT.en.remove }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove Koda from this computer' });
    await expect(dialog.getByRole('region', { name: TEXT.en.hosts })).toBeVisible();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
  });
});

for (const [theme, lang] of [
  ['dark', 'en'],
  ['light', 'en'],
  ['dark', 'pt-BR'],
] as const)
  test(`axe: privacy and its dialogs in ${theme}, ${lang}`, async ({ page }) => {
    test.setTimeout(60_000);
    const text = TEXT[lang];
    await open(page, `?theme=${theme}&lang=${lang}`);
    const reports = page.getByRole('switch', { name: text.reports });
    await reports.waitFor();
    expect(await blockingViolations(page)).toEqual([]);

    const dialog = page.getByRole('dialog');
    await reports.click();
    await dialog.getByText('"core.internal"').waitFor();
    expect(await blockingViolations(page)).toEqual([]);
    await dialog
      .getByRole('button', { name: text.reports.split(' ')[0] })
      .last()
      .click();
    await expect(reports).toBeChecked();
    expect(await blockingViolations(page)).toEqual([]);

    await page.getByRole('button', { name: text.export }).click();
    await dialog.getByRole('checkbox').click();
    expect(await blockingViolations(page)).toEqual([]);
    await dialog.getByRole('button', { name: text.cancel }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: text.remove }).click();
    await dialog.getByRole('region', { name: text.hosts }).waitFor();
    expect(await blockingViolations(page)).toEqual([]);
    await dialog.getByRole('checkbox', { name: text.data }).click();
    await expect(dialog.getByRole('textbox')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });
