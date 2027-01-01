import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query: string) => page.goto(`/?${query}#/settings/about`);
const TEXT = {
  en: {
    ...{ restart: 'Restart to update', download: 'Download', safe: 'Safe mode' },
    ...{ failed: 'Couldn’t check for updates.', back: 'Go back to Koda' },
  },
  'pt-BR': {
    ...{ restart: 'Reiniciar para atualizar', download: 'Baixar', safe: 'Modo de segurança' },
    ...{ failed: 'Não foi possível verificar atualizações.', back: 'Voltar ao Koda' },
  },
} as const;

test('L29 AC 5: with the keyboard, from the version that was found to the restart', async ({
  page,
}) => {
  await open(page, 'update=available');
  const row = page.locator('[data-setting="checkUpdates"]');
  await row.getByRole('button', { name: 'Download' }).press('Enter');
  await expect(row.getByRole('progressbar')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Restart to update' })).toBeVisible();
  await expect(page.getByText('Update ready', { exact: true })).toBeVisible();
});

test('L29 §9: a build of the source says that it has no updates', async ({ page }) => {
  await page.goto('/#/settings/about');
  await expect(page.getByText('Updates are off in development builds.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Safe mode' })).toHaveCount(0);
});

for (const [theme, lang] of [
  ['dark', 'en'],
  ['light', 'en'],
  ['dark', 'pt-BR'],
] as const)
  test(`axe: updates and safe mode in ${theme}, ${lang}`, async ({ page }) => {
    test.setTimeout(90_000);
    const text = TEXT[lang];
    const base = `theme=${theme}&lang=${lang}`;
    await open(page, `${base}&update=ready&safe=1`);
    await page.getByRole('button', { name: text.restart }).waitFor();
    await page
      .getByRole('region', { name: text.safe })
      .getByRole('button', { name: text.back })
      .waitFor();
    expect(await blockingViolations(page)).toEqual([]);
    await open(page, `${base}&update=notify`);
    await page.getByRole('main').getByRole('button', { name: text.download }).waitFor();
    expect(await blockingViolations(page)).toEqual([]);
    await open(page, `${base}&update=error`);
    await page.getByText(text.failed).waitFor();
    expect(await blockingViolations(page)).toEqual([]);
  });
