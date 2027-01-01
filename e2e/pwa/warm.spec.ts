import { record } from '../../test/fixtures/perf-record';
import { expect, test } from './fixtures';
import { toolCall } from './model';
import { goTo, pair, say } from './phone';

/** L27 B20: the marks are made in the page, so what the harness needs does not count. */

test('L27 B20: a warm phone paints its shell within 1 s and the inbox with live data within 2 s', async ({
  page,
  direct: { first, home },
}) => {
  await pair(page, first.client);
  home.replies.push(toolCall('write_file', { path: 'note.md', content: '# Note\n' }));
  await say(page, first.conversationId, 'Write the note');
  await expect(page.getByRole('button', { name: 'Allow once' }).first()).toBeVisible();
  await goTo(page, '/inbox');
  await page.evaluate(async () => void (await navigator.serviceWorker.ready));
  await page.addInitScript(() => {
    const seen = (name: string, found: () => unknown) => {
      if (performance.getEntriesByName(name).length === 0 && found()) performance.mark(name);
    };
    new MutationObserver(() => {
      seen('shell', () => document.querySelector('header button'));
      seen('inbox', () => document.querySelector('main')?.textContent?.includes('write_file'));
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.reload();
  await expect(
    page
      .getByRole('main')
      .getByText(/write_file/)
      .first(),
  ).toBeVisible();
  const { shell, inbox, workers } = await page.evaluate(() => ({
    shell: performance.getEntriesByName('shell')[0]?.startTime,
    inbox: performance.getEntriesByName('inbox')[0]?.startTime,
    workers: performance
      .getEntriesByType('resource')
      .filter(({ name }) => name.includes('/assets/index-'))
      .map((entry) => (entry as PerformanceResourceTiming).workerStart > 0),
  }));
  record('B20.shell', shell ?? Number.NaN, 1);
  record('B20.inbox', inbox ?? Number.NaN, 1);
  // The shell came out of the cache of the worker.
  expect(workers.length).toBeGreaterThan(0);
  expect(workers).not.toContain(false);
  expect(shell).toBeLessThan(1_000);
  expect(inbox).toBeLessThan(2_000);
});
