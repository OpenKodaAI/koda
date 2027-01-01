import { blockingViolations } from './axe';
import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

/** The layout of a phone (ADR 0204): one bar, five places at the thumb, sheets from below. */
const TEXT = {
  en: {
    ...{ nav: 'Workspace', more: 'More', back: /^Back/, tasks: 'Tasks' },
    ...{ settings: 'Settings', general: 'General', reports: 'Reports', newTask: 'New task' },
    ...{ answer: /^Answer/, asks: /needs a decision/, list: 'Chats' },
    ...{
      account: /^Account/,
      activity: 'Agent activity',
      compact: /^Compact/,
      undo: 'Undo',
      reply: 'Reply',
      unread: 'Mark as unread',
      snoozed: /^Snoozed until/,
    },
  },
  'pt-BR': {
    ...{ nav: 'Espaço de trabalho', more: 'Mais' },
    ...{ back: /^Voltar/, tasks: 'Tarefas', settings: 'Configurações', general: 'Geral' },
    ...{ reports: 'Relatórios', newTask: 'Nova tarefa', answer: /^Responder/ },
    ...{ asks: /precisa de uma decisão/, list: 'Conversas' },
    ...{ account: /^Conta/, undo: 'Desfazer', reply: 'Responder' },
    ...{ activity: 'Atividade do agente', compact: /^Compacta/ },
    ...{ unread: 'Marcar como não lido', snoozed: /^Adiado até/ },
  },
};

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

/** Each button of the bar and the navigation that is easy to miss with a finger. */
const small = (page: Page) =>
  page.evaluate(() => {
    const nav = document.querySelector('main')?.parentElement?.nextElementSibling;
    return [
      ...document.querySelectorAll('header button'),
      ...(nav?.querySelectorAll('button') ?? []),
    ]
      .filter((one) => one.getBoundingClientRect().width > 0)
      .filter((one) => {
        const { width, height } = one.getBoundingClientRect();
        const before = getComputedStyle(one, '::before');
        const reach = Math.max(height, parseFloat(before.height) || 0);
        // A part of a row of choices has the row around it.
        const needs = /tab|radio/.test(one.getAttribute('role') ?? '') ? 40 : 44;
        return reach < needs || Math.max(width, parseFloat(before.width) || 0) < 40;
      })
      .map((one) => one.getAttribute('aria-label') ?? one.textContent);
  });

for (const [theme, lang] of [
  ['dark', 'en'],
  ['light', 'pt-BR'],
] as const) {
  const text = TEXT[lang];
  const at = (route: string) => `/?theme=${theme}&lang=${lang}&live=off#${route}`;

  test.describe(`${theme}, ${lang}`, () => {
    test('one name, one arrow and nothing too small on every place', async ({ page }) => {
      await page.goto(at('/home'));
      await expect(page.getByRole('navigation', { name: text.nav })).toBeVisible();
      for (const [route, arrows] of [
        ['/inbox', 0],
        ['/tasks', 0],
        ['/agents', 0],
        ['/automations', 0],
        ['/reports', 0],
        ['/settings', 1],
        ['/settings/general', 1],
        ['/agents/new', 1],
        ['/chat/dm-rune', 1],
      ] as const) {
        await page.evaluate((to) => void (location.hash = to), route);
        const heading = page.getByRole('heading', { level: 1 });
        await expect(heading, route).toHaveCount(1);
        await expect(heading).toBeVisible();
        const arrow = page.locator('header').getByRole('button', { name: text.back });
        if (arrows) await expect(arrow.first(), route).toBeVisible();
        expect(await arrow.filter({ visible: true }).count(), route).toBe(arrows);
        expect(await small(page), route).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBe(390);
      }
      expect(await blockingViolations(page)).toEqual([]);
    });

    test('a conversation is opened from the list, and its arrow leads back there', async ({
      page,
    }) => {
      await page.goto(at('/tasks'));
      const chats = page.getByRole('button', { name: text.list, exact: true });
      await chats.tap();
      await expect(chats).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('heading', { level: 1, name: text.list })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await page.getByRole('complementary').getByText('Rune', { exact: true }).first().tap();
      await expect(page).toHaveURL(/#\/chat\/dm-rune/);
      // A conversation has the whole window.
      await expect(page.getByRole('navigation', { name: text.nav })).toBeHidden();
      await page.getByRole('button', { name: text.back }).tap();
      await expect(page.getByRole('heading', { level: 1, name: text.list })).toBeVisible();
      await page.getByRole('button', { name: text.tasks, exact: false }).first().tap();
      await expect(page.getByRole('heading', { level: 1, name: text.tasks })).toBeVisible();
      await expect(chats).toHaveAttribute('aria-expanded', 'false');
    });

    test('what is rare is under More, in a sheet that can be pulled down', async ({ page }) => {
      await page.goto(at('/home'));
      const more = page.getByRole('button', { name: text.more, exact: true });
      const sheet = page.getByRole('dialog', { name: text.more });
      await more.tap();
      await expect(sheet.getByRole('button', { name: text.reports })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      const box = await sheet.boundingBox();
      expect(box?.width).toBe(390);
      const grip = (box?.y ?? 0) + 10;
      await page.mouse.move(195, grip);
      await page.mouse.down();
      await page.mouse.move(195, grip + 90, { steps: 5 });
      await page.mouse.move(195, grip + 240, { steps: 5 });
      await page.mouse.up();
      await expect(sheet).toBeHidden();
      await more.tap();
      await sheet.getByRole('button', { name: text.reports }).tap();
      await expect(page.getByRole('heading', { level: 1, name: text.reports })).toBeVisible();
      await expect(sheet).toBeHidden();
    });

    test('the account is under More', async ({ page }) => {
      await page.goto(at('/home'));
      await page.getByRole('button', { name: text.more, exact: true }).tap();
      await page.getByRole('dialog').getByRole('button', { name: text.account }).tap();
      await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 });
      await page.getByRole('menuitem', { name: text.settings }).tap();
      await expect(page.getByRole('navigation', { name: text.settings })).toBeVisible();
      await expect(page.getByRole('dialog')).toBeHidden();
    });

    test('a menu in a menu opens where there is room: under its row', async ({ page }) => {
      await page.goto(at('/chat/dm-rune'));
      const more = page.locator('header').getByRole('button', { name: text.more, exact: true });
      await more.tap();
      await page.getByRole('menuitem', { name: text.activity }).tap();
      const level = page.getByRole('menuitemradio', { name: text.compact });
      await expect(level).toBeInViewport({ ratio: 1 });
      expect(await blockingViolations(page)).toEqual([]);
      await level.tap();
      await expect(page.getByRole('menu')).toBeHidden();
    });

    test('a tap on a message shows what can be done with it', async ({ page }) => {
      await page.goto(at('/chat/launch'));
      const messages = page.getByRole('article');
      const reply = (index: number) =>
        messages.nth(index).getByRole('button', { name: text.reply, exact: true });
      // The last answer always shows it, another message when it is chosen.
      await expect(reply(-1)).toBeVisible();
      await expect(reply(-2)).toBeHidden();
      await messages.nth(-2).locator('p').first().tap();
      await expect(reply(-2)).toBeVisible();
      expect((await reply(-2).boundingBox())?.height).toBeGreaterThanOrEqual(32);
      // The words have the whole width: no gutter for the mascot.
      const words = await messages.nth(-2).locator('p').first().boundingBox();
      expect(words?.x).toBeLessThanOrEqual(16);
      expect(await blockingViolations(page)).toEqual([]);
    });

    test('a row of the inbox is pulled aside: read, or later', async ({ page }) => {
      await page.goto(at('/inbox'));
      const pull = async (row: Locator, by: number) => {
        await row.scrollIntoViewIfNeeded();
        const box = await row.boundingBox();
        const [x, y] = [(box?.x ?? 0) + 180, (box?.y ?? 0) + 30];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + by / 2, y, { steps: 5 });
        await page.mouse.move(x + by, y, { steps: 5 });
        await page.mouse.up();
      };
      const row = page.locator('[data-inbox-id]').filter({ hasText: 'Handoff summary outline' });
      const unread = row.getByRole('button', { name: text.unread, includeHidden: true });
      await expect(row).toBeVisible();
      await expect(unread).toHaveCount(0);
      // Too short a pull does nothing, and is no press either.
      await pull(row, 40);
      await expect(unread).toHaveCount(0);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await pull(row, 130);
      await expect(unread).toHaveCount(1);
      await pull(row, -130);
      await expect(page.getByText(text.snoozed).first()).toBeVisible();
      await expect(row).toHaveCount(0);
    });

    test('the settings are a list, and a page leads back to it', async ({ page }) => {
      await page.goto(at('/home'));
      await page.getByRole('button', { name: text.more, exact: true }).tap();
      await page.getByRole('dialog').getByRole('button', { name: text.settings }).tap();
      await page.getByRole('navigation', { name: text.settings }).getByText(text.general).tap();
      await expect(page.getByRole('heading', { level: 1, name: text.general })).toBeVisible();
      await page.getByRole('button', { name: text.back }).tap();
      await expect(page.getByRole('navigation', { name: text.settings })).toBeVisible();
      await page.getByRole('button', { name: text.back }).tap();
      await expect(page).toHaveURL(/#\/home/);
    });

    test('a request is asked once: the card leads to it and goes', async ({ page }) => {
      await page.goto(at('/chat/dm-rune'));
      const card = page.getByRole('region', { name: text.asks });
      await expect(card).toBeVisible();
      // One line over the composer, whatever it asks.
      expect((await card.boundingBox())?.height).toBeLessThanOrEqual(56);
      await card.getByRole('button', { name: text.answer }).tap();
      await expect(card).toBeHidden();
      const request = page.locator('[data-request]').filter({ visible: true }).first();
      await expect(request).toBeInViewport({ ratio: 0.9 });
      // The question shows with its answers.
      const question = request
        .locator('xpath=ancestor::*[@data-request-card]')
        .getByRole('heading');
      await expect(question).toBeInViewport({ ratio: 1 });
      for (const button of await request.getByRole('button').all())
        expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      expect(await blockingViolations(page)).toEqual([]);
      // The answer can be taken back in one place too: there, and not in the card again.
      await request.getByRole('button').first().tap();
      const undo = page.getByRole('button', { name: text.undo });
      await expect(undo.first()).toBeVisible();
      await page.waitForTimeout(600);
      // Now, and not in a while: the time to take it back is short.
      expect(await undo.count()).toBe(1);
    });

    test('a field does not make the browser zoom, and a form fits', async ({ page }) => {
      await page.goto(at('/tasks'));
      await page.getByRole('button', { name: text.newTask }).tap();
      const sheet = page.getByRole('dialog', { name: text.newTask });
      await expect(sheet.getByRole('textbox').first()).toBeVisible();
      const sizes = await page
        .locator('input, textarea')
        .evaluateAll((all) => all.map((one) => parseFloat(getComputedStyle(one).fontSize)));
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
      expect(await sheet.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    });
  });
}
