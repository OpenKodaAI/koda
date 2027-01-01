import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** Computer use on a host (L23 §5.11): what the person allows, what a fill asks and whose page it is. */

const go = (page: Page, path: string) =>
  page.evaluate((hash) => {
    window.location.hash = hash;
  }, path);

const TEXT = {
  en: {
    ...{ allow: 'Allow Invoices on hosts', create: 'Create', item: 'New chat on a host' },
    ...{ runOn: 'Run on', agent: 'Agent', start: 'Start chat', ask: /Ask anything/ },
    ...{ answer: 'Answer', fill: 'Fill in a saved sign-in?', password: 'Fills in the password of' },
    ...{ yes: 'Allow once', takeOver: /· browser on mac-mini$/, open: 'Open the page' },
    ...{ reports: 'The page is on mac-mini, which gives this address:' },
    ...{ details: 'Details of mac-mini', screen: /while the control of a screen is off/ },
  },
  'pt-BR': {
    ...{ allow: 'Permitir Invoices em hosts', create: 'Criar', item: 'Nova conversa em um host' },
    ...{ runOn: 'Executar em', agent: 'Agente', start: 'Começar conversa', ask: /Pergunte/ },
    ...{ answer: 'Responder à pergunta', fill: 'Preencher um acesso salvo?' },
    ...{ password: 'Preenche a senha de', yes: 'Permitir uma vez' },
    ...{ takeOver: /· navegador em mac-mini$/, open: 'Abrir a página' },
    ...{ reports: 'A página está em mac-mini, que informa este endereço:' },
    ...{ details: 'Detalhes de mac-mini', screen: /enquanto o controle da tela estiver desligado/ },
  },
};

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: computer use on a host in ${theme}, ${lang}`, async ({ page }) => {
      const text = TEXT[lang];
      await page.goto(`/?theme=${theme}&lang=${lang}#/settings/computer`);
      const allow = page.getByRole('switch', { name: text.allow });
      await allow.click();
      await expect(allow).toBeChecked();
      expect(await blockingViolations(page)).toEqual([]);

      await go(page, '#/home');
      await page.getByRole('button', { name: text.create, exact: true }).click();
      await page.getByRole('menuitem', { name: text.item }).click();
      const dialog = page.getByRole('dialog', { name: text.item });
      await dialog.getByRole('combobox', { name: text.runOn }).click();
      await page.getByRole('option', { name: /mac-mini/ }).click();
      await dialog.getByRole('combobox', { name: text.agent }).click();
      await page.getByRole('option', { name: /Juno/ }).click();
      await dialog.getByRole('button', { name: text.start }).click();
      const box = page.getByRole('textbox', { name: text.ask });
      await box.fill('fixture:signIn');
      await page.keyboard.press('Enter');

      // The pinned card is small, and it still says where the password goes.
      const pinned = page.getByRole('region', { name: /Juno/ });
      await pinned.getByRole('button', { name: text.answer, exact: true }).click();
      const question = pinned.getByRole('group', { name: text.fill });
      for (const fact of ['mac-mini', 'https://example.com', text.password])
        await expect(question.getByText(fact, { exact: true })).toBeVisible();
      await expect(question.getByRole('button')).toHaveCount(2);
      expect(await blockingViolations(page)).toEqual([]);
      await question.getByRole('button', { name: text.yes }).click();
      await expect(page.getByRole('main').getByText('I am signed in.')).toBeVisible({
        timeout: 20_000,
      });

      await box.fill('fixture:takeOver');
      await page.keyboard.press('Enter');
      const session = page.getByRole('group', { name: text.takeOver }).last();
      await session.getByRole('button', { name: text.open }).click();
      await expect(session.getByText(text.reports)).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);

      await go(page, '#/settings/hosts');
      await page.getByRole('button', { name: text.details }).click();
      await expect(page.getByText(text.screen)).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
    });
