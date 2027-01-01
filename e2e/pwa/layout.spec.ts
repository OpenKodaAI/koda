import { expect, test } from './fixtures';
import { textReply, toolCall } from './model';
import { goTo, pair, ready, say } from './phone';

const SETTINGS = [
  ...['profile', 'general', 'appearance', 'language', 'notifications', 'shortcuts', 'providers'],
  ...['integrations', 'agents', 'tasks', 'automations', 'memory', 'safety', 'remote', 'hosts'],
  ...['git', 'labs', 'privacy', 'about'],
];
/** The routes that a phone reaches from its sidebar. */
const PAGES = [
  ...['/home', '/inbox', '/tasks', '/tasks/workflow', '/automations', '/reports', '/code'],
  ...['/agents', '/agents/new', '/agents/skills', '/agents/ID', '/agents/ID?section=memory'],
  ...['/agents/ID?section=artifacts', '/integrations', '/providers'],
  ...SETTINGS.map((section) => `/settings/${section}`),
];

const LOADING = [
  '[aria-busy="true"]',
  ...['Loading', 'Carregando'].map((word) => `[role="status"][aria-label^="${word}"]`),
]
  .map((one) => `main ${one}`)
  .join(', ');

/** One run names every page that does not fit. */
const each = expect.configure({ soft: true });

/** What stands out of the window on the right and cannot be scrolled to. */
const outside = () =>
  [...document.querySelectorAll('main *, header *')]
    .filter((one) => {
      const { width, left, right } = one.getBoundingClientRect();
      if (width === 0 || left >= innerWidth || right <= innerWidth + 1) return false;
      for (let up = one.parentElement; up; up = up.parentElement)
        if (/auto|scroll/.test(getComputedStyle(up).overflowX)) return false;
      return true;
    })
    .map((one) => `${one.outerHTML.slice(0, 200)}`);

test('L24 §9: every page of the sidebar fits a phone of 390 px', async ({
  page,
  direct: { first, home },
}) => {
  await pair(page, first.client);
  home.replies.push(
    toolCall('write_file', { path: 'a-long-name-of-a-note.md', content: '# Note\n' }),
    textReply(['Written.']),
  );
  await say(page, first.conversationId, 'Write the note');
  await expect(page.getByRole('button', { name: 'Allow once' }).first()).toBeVisible();
  expect(await page.evaluate(outside)).toEqual([]);
  // The words of the second language are longer. Each device has a language of its own.
  for (const locale of ['en', 'pt-BR'] as const) {
    if (locale === 'pt-BR') {
      await goTo(page, '/settings/language');
      await page.getByRole('combobox', { name: 'Language', exact: true }).click();
      await page.getByRole('option', { name: 'Português (Brasil)' }).click();
    }
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    for (const route of PAGES) {
      const to = route.replace('ID', first.agent.id);
      await goTo(page, to);
      await ready(page);
      await expect(page.locator(LOADING)).toHaveCount(0);
      expect(page.url()).toContain(`#${to}`);
      // A list that comes later first has its grey bars.
      await each.poll(() => page.evaluate(outside), { message: `${route} ${locale}` }).toEqual([]);
    }
  }
});
