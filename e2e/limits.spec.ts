import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** The screens of M11 G4: the place of an MCP server, and the limits a person can set. */
const TEXT = {
  en: {
    ...{ add: 'Add MCP server', name: 'Name', command: 'Command', place: 'Runs on' },
    ...{ test: 'Test connection', review: 'Runs on mac-mini', steps: 'Steps in one run' },
    ...{ range: /Between 5 and 500/, save: /^Save (Ctrl|⌘)/, time: 'Time limits' },
    ...{ requests: 'Requests', number: /^Enter a number from 1 to 32/ },
    ...{
      byHand: 'Fill in by hand',
      advanced: 'Advanced',
      work: 'Work',
      more: 'Address and limits',
    },
  },
  'pt-BR': {
    ...{ add: 'Novo servidor MCP', name: 'Nome', command: 'Comando', place: 'Roda em' },
    ...{ test: 'Testar conexão', review: 'Roda em mac-mini', steps: 'Etapas em uma execução' },
    ...{ range: /Entre 5 e 500/, save: /^Salvar (Ctrl|⌘)/, time: 'Limites de tempo' },
    ...{ requests: 'Requisições', number: /^Digite um número de 1 a 32/ },
    ...{
      byHand: 'Preencher à mão',
      advanced: 'Avançado',
      work: 'Trabalho',
      more: 'Endereço e limites',
    },
  },
};

/** Nothing of the page or of its dialog is wider than a phone. */
async function narrow(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('[role="dialog"]')]
      .map((node) => node.scrollWidth - node.clientWidth)
      .filter((over) => over > 0),
  );
  expect(wide).toEqual([]);
}

for (const [theme, lang] of [
  ['light', 'en'],
  ['dark', 'pt-BR'],
] as const) {
  const text = TEXT[lang];
  const at = (route: string) => `/?theme=${theme}&lang=${lang}#${route}`;

  test.describe(`${theme}, ${lang}`, () => {
    test.use({ transport: 'mock', reducedMotion: 'reduce' });

    test('L15 §5.15: an MCP server is put on a host, and the review says so', async ({ page }) => {
      await page.goto(at('/integrations'));
      await page.getByRole('button', { name: text.add, exact: true }).press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: text.byHand }).click();
      await dialog.getByLabel(text.name, { exact: true }).fill('fixture-host');
      await dialog.getByLabel(text.command, { exact: true }).fill('fixture-server');
      await dialog.getByRole('button', { name: text.advanced, exact: true }).press('Enter');
      await dialog.getByRole('combobox', { name: text.place }).press('Enter');
      await page.getByRole('option', { name: /mac-mini/ }).click();
      expect(await blockingViolations(page)).toEqual([]);
      await dialog.getByRole('button', { name: text.test, exact: true }).click();
      await expect(dialog.getByText(text.review)).toBeVisible();
      await narrow(page);
    });

    test('L10 §9: the limits of an agent are changed and kept', async ({ page }) => {
      await page.goto(at('/agents/nova?section=limits'));
      const steps = page.getByLabel(text.steps, { exact: true });
      const work = page.getByRole('button', { name: text.work, exact: true });
      await work.press('Enter');
      await steps.fill('0');
      await expect(page.getByText(text.range)).toBeVisible();
      await steps.fill('40');
      expect(await blockingViolations(page)).toEqual([]);
      const save = page.getByRole('button', { name: text.save });
      await save.press('Enter');
      await expect(save).toBeHidden();
      await page.goto(at('/agents/nova'));
      await page.goto(at('/agents/nova?section=limits'));
      await work.press('Enter');
      await expect(steps).toHaveValue('40');
      await narrow(page);
    });

    test('L04 §9.1: a connection says how much it does at once', async ({ page }) => {
      await page.goto(at('/providers'));
      await page.getByRole('button', { name: /^OpenAI/ }).press('Enter');
      await page.getByRole('button', { name: text.more, exact: true }).press('Enter');
      const requests = page.getByLabel(text.requests, { exact: true });
      await requests.fill('99');
      await expect(page.getByText(text.number)).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await narrow(page);
    });

    test('L26 §9: the times of the hosts are on their page', async ({ page }) => {
      await page.goto(at('/settings/hosts'));
      await expect(page.getByRole('heading', { name: text.time })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await narrow(page);
    });
  });
}
