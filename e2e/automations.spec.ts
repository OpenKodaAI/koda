import { blockingViolations } from './axe';
import { expect, test } from './fixtures';

test.describe('automations on the Core', () => {
  test('L18 §9: creates a webhook automation and shows its address and secret', async ({
    page,
  }) => {
    await page.goto('/#/automations?new=1');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^Blank/ }).click();
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Deploy finished');
    await dialog.getByRole('radio', { name: 'Webhook' }).click();
    await dialog.getByRole('combobox', { name: 'Instructions' }).fill('Say what was deployed.');
    await dialog.getByRole('button', { name: 'Create automation' }).click();
    await expect(page).toHaveURL(/#\/automations\/aut_/);
    const main = page.getByRole('main');
    await expect(main.getByRole('textbox', { name: 'Webhook URL' })).toHaveValue(/\/hooks\//);
    await main.getByRole('button', { name: 'Show secret' }).click();
    await expect(main.getByRole('button', { name: 'Hide secret' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('L18 §3.2: a paused automation stays paused after leaving and coming back', async ({
    page,
  }) => {
    await page.goto('/#/automations');
    const toggle = page.getByRole('main').getByRole('switch').first();
    const name = (await toggle.getAttribute('aria-label')) ?? '';
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(page.getByRole('switch', { name })).not.toBeChecked();
    await page.goto('/#/home');
    await page.goBack();
    await expect(page.getByRole('switch', { name })).not.toBeChecked();
  });

  test('L24b §9: an automation runs on a picked host, and only while Koda is open here', async ({
    page,
  }) => {
    await page.goto('/#/automations/auto-1');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Advanced' }).click();
    await expect(main).toContainText('Runs on this computer, while Koda is open.');
    await main.getByRole('combobox', { name: 'Run on' }).click();
    await page.getByRole('option', { name: /mac-mini/ }).click();
    await expect(main).toContainText('Runs on mac-mini, while this computer is on');
  });

  test('L16 §5.11: Webhooks in Integrations opens a new automation with that trigger', async ({
    page,
  }) => {
    await page.goto('/#/integrations');
    await page.getByRole('searchbox', { name: 'Search apps and MCP servers' }).fill('webhook');
    await page.getByRole('button', { name: /^New automation/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: 'Webhook' })).toBeChecked();
  });

  test('L18 §5.10: Settings has the limits, the address and the webhooks at other services', async ({
    page,
  }) => {
    await page.goto('/#/settings/automations');
    const section = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(section.getByRole('heading').first()).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  for (const [theme, lang, title] of [
    ['light', 'en', 'Automations'],
    ['dark', 'pt-BR', 'Automações'],
  ] as const) {
    test(`shows the list and one automation in ${lang} and ${theme}`, async ({ page }) => {
      await page.goto(`/?theme=${theme}&lang=${lang}#/automations`);
      await expect(page.getByRole('heading', { name: title }).first()).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await page.goto(`/?theme=${theme}&lang=${lang}#/automations/auto-1`);
      await expect(page.getByRole('main').getByRole('switch').first()).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
    });
  }
});

const THERE = {
  en: {
    ...{
      details: 'Details of mac-mini',
      start: 'Let it run on its own',
      agree: /^I understand and/,
    },
    ...{ on: 'Turn on', off: 'Turn off', advanced: 'Advanced', runOn: 'Run on' },
    ...{ there: /^Run on mac-mini even when/, allow: /^Allow on hosts/, go: 'Run there' },
    ...{ takeOver: 'Take over now' },
  },
  'pt-BR': {
    ...{ details: 'Detalhes de mac-mini', start: 'Deixar funcionar sozinho', agree: /^Entendo e/ },
    ...{ on: 'Ligar', off: 'Desligar', advanced: 'Avançado', runOn: 'Executar em' },
    ...{ there: /^Executar em mac-mini mesmo/, allow: /^Permitir em hosts/, go: 'Executar lá' },
    ...{ takeOver: 'Assumir agora' },
  },
};
for (const [theme, lang] of [
  ['light', 'en'],
  ['dark', 'pt-BR'],
] as const)
  test(`L18 §5.13.6: an automation goes to a host and comes back in ${lang} and ${theme}`, async ({
    page,
  }) => {
    const text = THERE[lang];
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
    await page.goto(`/?theme=${theme}&lang=${lang}#/settings/hosts`);
    await button(text.details).click();
    await button(text.start).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox', { name: text.agree }).click();
    await dialog.getByRole('button', { name: text.on, exact: true }).click();
    await expect(button(text.off)).toBeVisible();

    // The mock Core of this page goes on, so the address changes without a load.
    await page.evaluate(() => (location.hash = '#/automations/auto-1'));
    await button(text.advanced).click();
    await page.getByRole('combobox', { name: text.runOn }).click();
    await page.getByRole('option', { name: /mac-mini/ }).click();
    const there = page.getByRole('switch', { name: text.there });
    await there.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    const allow = dialog.getByRole('button', { name: text.allow });
    for (let left = await allow.count(); left > 0; left -= 1) {
      await allow.first().click();
      // The Core says the risk of that service first.
      await page.getByRole('dialog').last().getByRole('button', { name: text.allow }).click();
      await expect(allow).toHaveCount(left - 1);
    }
    await dialog.getByRole('button', { name: text.go }).click();
    await expect(dialog).toBeHidden();
    await expect(there).toBeChecked();
    await expect(button(text.takeOver)).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await button(text.takeOver).click();
    expect(await blockingViolations(page)).toEqual([]);
    await dialog.getByRole('button', { name: text.takeOver }).click();
    await expect(there).not.toBeChecked();
  });

test.describe('without data', () => {
  test.use({ seed: 'empty' });
  test('L18 §9: an empty list offers the templates', async ({ page }) => {
    // A workspace without data opens the welcome first, from any address.
    await page.goto('/');
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
    await expect(page).not.toHaveURL(/welcome/);
    await page.goto('/#/automations');
    await expect(page.getByText('Morning digest')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });
});
