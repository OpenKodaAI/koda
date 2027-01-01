import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** The screens of M11 G3: what an agent did, earlier instructions, a new start, and repair. */
const TEXT = {
  en: {
    ...{ recent: 'Recent activity', more: 'Show more', history: 'History', current: '(current)' },
    ...{ instructions: 'Instructions', mine: 'What you were writing', edit: 'Edit' },
    ...{ over: 'Start over', ask: 'Start over?', blank: /How do you want to start\?/ },
    ...{ check: 'Check now', checked: 'No damage found', rebuild: 'Rebuild' },
    ...{ rebuilt: 'Lists and search rebuilt', change: 'Change', does: 'What this tool does' },
    ...{ send: 'Send', save: 'Save', back: 'Use what the server says', review: 'Review' },
    ...{ fresh: 'Next', name: 'Name' },
  },
  'pt-BR': {
    ...{ recent: 'Atividade recente', more: 'Mostrar mais', history: 'Histórico' },
    ...{ current: '(atual)', instructions: 'Instruções', mine: 'O que você estava escrevendo' },
    ...{ edit: 'Editar', over: 'Começar de novo', ask: 'Começar de novo?' },
    ...{ blank: /Como você quer começar\?/, check: 'Verificar agora' },
    ...{ checked: 'Nenhum dano encontrado', rebuild: 'Refazer' },
    ...{
      rebuilt: 'Listas e pesquisa refeitas',
      change: 'Mudar',
      does: 'O que esta ferramenta faz',
    },
    ...{ send: 'Enviar', save: 'Salvar', back: 'Usar o que o servidor diz', review: 'Revisar' },
    ...{ fresh: 'Avançar', name: 'Nome' },
  },
};
const FILESYSTEM = 'mcp_01JM0CK0000000000056ZJ3WAJ';

/** Nothing of the page or of its dialog is wider than a phone. */
async function narrow(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('[role="dialog"]')]
      .map((node) => node.scrollWidth - node.clientWidth)
      .filter((over) => over > 0),
  );
  expect(wide).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 900 });
}

for (const [theme, lang] of [
  ['light', 'en'],
  ['dark', 'pt-BR'],
] as const) {
  const text = TEXT[lang];
  const at = (route: string) => `/?theme=${theme}&lang=${lang}#${route}`;

  test.describe(`${theme}, ${lang}`, () => {
    test.use({ reducedMotion: 'reduce' });

    test('L10 §5.6.4: reads on in what an agent did', async ({ page }) => {
      await page.goto(at('/agents/nova'));
      const feed = page.getByRole('region', { name: text.recent });
      const rows = feed.getByRole('listitem');
      await expect(rows).toHaveCount(10);
      const more = feed.getByRole('button', { name: text.more });
      await more.press('Enter');
      await expect.poll(() => rows.count()).toBeGreaterThan(10);
      expect(await blockingViolations(page)).toEqual([]);
      await narrow(page);
    });

    test('L10 §2: takes earlier instructions, and what was being written stays', async ({
      page,
    }) => {
      await page.goto(at('/agents/nova?section=instructions'));
      const editor = page.getByRole('textbox', { name: text.instructions });
      const before = await editor.inputValue();
      await editor.fill('Half a thought');
      const history = page.getByRole('button', { name: text.history });
      await history.press('Enter');
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem').first()).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await menu.getByRole('menuitem', { name: text.current }).press('Enter');
      await expect(editor).toHaveValue(before);
      await history.press('Enter');
      await menu.getByRole('menuitem', { name: text.mine }).press('Enter');
      await expect(editor).toHaveValue('Half a thought');
    });

    test('L10 §9: starts a new agent over', async ({ page }) => {
      await page.goto(at('/agents/new'));
      // The bar of the window has a "Forward" with the same word in Portuguese.
      const main = page.getByRole('main');
      await main.getByRole('button', { name: text.fresh, exact: true }).press('Enter');
      await page.getByRole('textbox', { name: text.name, exact: true }).fill('Drafty');
      await page.getByRole('button', { name: text.over }).press('Enter');
      const dialog = page.getByRole('dialog', { name: text.ask });
      await expect(dialog).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await dialog.getByRole('button', { name: text.over }).press('Enter');
      await expect(page.getByRole('heading', { name: text.blank })).toBeVisible();
      await expect(page.getByRole('button', { name: text.over })).toBeHidden();
      await page.goto('about:blank');
    });

    test('L02 §5.9: looks for damage and builds the lists again', async ({ page }) => {
      await page.goto(at('/settings/privacy'));
      // The group is folded: few people look for damage (R5775).
      await page.getByRole('button', { name: /^(Maintenance|Manutenção)$/ }).press('Enter');
      await page.getByRole('button', { name: text.check }).press('Enter');
      await expect(page.getByText(text.checked)).toBeVisible();
      await page.getByRole('button', { name: text.rebuild, exact: true }).press('Enter');
      await expect(page.getByText(text.rebuilt)).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await narrow(page);
    });

    test('L08 §5.3: says what a tool of a server does, and takes it back', async ({ page }) => {
      await page.goto(at(`/integrations?mcp=${FILESYSTEM}`));
      const review = page.getByRole('dialog', { name: text.review });
      await review.getByRole('button', { name: text.change, exact: true }).first().press('Enter');
      const form = review.getByRole('group', { name: text.does });
      const send = form.getByRole('checkbox', { name: text.send });
      await send.press('Space');
      await expect(send).toBeChecked();
      expect(await blockingViolations(page)).toEqual([]);
      await narrow(page);
      await form.getByRole('button', { name: text.save }).press('Enter');
      await expect(form).toBeHidden();
      await expect(review.getByText(new RegExp(`, ${text.send}$`)).first()).toBeVisible();
      await review.getByRole('button', { name: text.change, exact: true }).first().press('Enter');
      await form.getByRole('button', { name: text.back }).press('Enter');
      await expect(form).toBeHidden();
      await expect(review.getByText(new RegExp(`, ${text.send}$`))).toHaveCount(0);
    });
  });
}
