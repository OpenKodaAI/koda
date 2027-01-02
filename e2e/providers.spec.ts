import { blockingViolations } from './axe';
import { expect, test } from './fixtures';

for (const [lang, words] of [
  [
    'en',
    {
      change: 'Change',
      context: 'Context window, in tokens',
      save: 'Save',
      back: 'Use the published facts',
      typed: '150,000',
    },
  ],
  [
    'pt-BR',
    {
      change: 'Mudar',
      context: 'Janela de contexto, em tokens',
      save: 'Salvar',
      back: 'Usar os dados publicados',
      typed: '150.000',
    },
  ],
] as const) {
  test(`L04 §9: correct a fact of a model by keyboard and take it back in ${lang}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/?lang=${lang}#/providers`);
    await page.locator('[role="tab"][data-value="models"]').press('Enter');
    await page
      .getByRole('button', { name: /GPT-6 Astra/ })
      .first()
      .press('Enter');
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('button', { name: words.change, exact: true }).press('Enter');
    await drawer.getByLabel(words.context).fill(words.typed);
    expect(await blockingViolations(page)).toEqual([]);
    await drawer.getByRole('button', { name: words.save, exact: true }).press('Enter');
    const back = drawer.getByRole('button', { name: words.back });
    await expect(back).toBeVisible();
    await expect(drawer.getByText('150k').first()).toBeVisible();
    await back.press('Enter');
    await expect(back).toBeHidden();
  });
}

test('R5811: a logo in Settings opens that provider, and the page lists what each model does', async ({
  page,
}) => {
  await page.goto('/#/settings/providers');
  await page.getByRole('link', { name: /^OpenAI/ }).click();
  await expect(page.getByRole('heading', { name: 'OpenAI', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#\/providers$/);
  await page.getByRole('button', { name: 'All providers' }).click();
  await page.getByRole('tab', { name: 'Models', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Model for Coding' })).toBeVisible();
});

for (const [lang, words] of [
  ['en', { skip: 'Skip', plan: 'Use your subscription', key: 'Or use an API key' }],
  ['pt-BR', { skip: 'Pular', plan: 'Use sua assinatura', key: 'Ou use uma chave de API' }],
] as const) {
  test(`L04 §9.5: a vendor with a plan and a key shows the plan first in ${lang}`, async ({
    page,
  }) => {
    await page.goto(`/?seed=empty&lang=${lang}#/providers`);
    await page.getByRole('button', { name: words.skip, exact: true }).click();
    await expect(page).not.toHaveURL(/#\/welcome$/);
    await page.goto(`/?seed=empty&lang=${lang}#/providers`);
    await page.getByRole('button', { name: /Kimi$/ }).press('Enter');
    const plan = page.getByRole('region', { name: words.plan });
    await expect(plan.getByRole('button', { name: /Kimi Code$/ })).toBeEnabled();
    const key = page.getByRole('heading', { name: words.key });
    const [above, below] = [await plan.boundingBox(), await key.boundingBox()];
    expect(above?.y).toBeLessThan(below?.y ?? 0);
    expect(await blockingViolations(page)).toEqual([]);
  });
}
