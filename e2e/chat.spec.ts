import { blockingViolations } from './axe';
import { expect, test } from './fixtures';

test.describe('a chat and its records', () => {
  test('R5583: follows a background job and stops it, on a phone in Portuguese', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?lang=pt-BR&theme=dark#/chat/dm-bolt');
    await page.getByRole('button', { name: /processos? em segundo plano/ }).click();
    const jobs = page.getByRole('dialog', { name: 'Processos em segundo plano' });
    expect(await blockingViolations(page)).toEqual([]);
    await jobs.getByRole('button', { name: /^Parar / }).click();
    await expect(jobs.getByRole('button', { name: /^Parar / })).toHaveCount(0);
    await jobs
      .getByRole('button', { name: /^Saída de / })
      .first()
      .click();
    await expect(page.getByRole('dialog', { name: /Saída de um processo/ })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  test('L27 B9: a conversation at rest stands still with reduced motion', async ({ page }) => {
    await page.goto('/#/chat/dm-nova');
    await expect(page.locator('main [data-row]').last()).toBeVisible();
    // Fifteen frames in a row with the same height and the same place. Before, no two were alike.
    await page.waitForFunction(() => {
      const view = document
        .querySelector('main [role="log"]')
        ?.closest('[data-radix-scroll-area-viewport]');
      const seen = window as { still?: number; last?: string };
      const now = `${String(view?.scrollTop)}/${String(view?.scrollHeight)}`;
      seen.still = now === seen.last ? (seen.still ?? 0) + 1 : 0;
      seen.last = now;
      return seen.still >= 15;
    });
  });

  test('R5583: opens the record of a tool call', async ({ page }) => {
    await page.goto('/#/chat/dm-bolt');
    const composer = page.getByRole('main').getByRole('textbox').last();
    await composer.fill('fixture:shellCall');
    await composer.press('Enter');
    await expect(page.getByRole('main').getByText('The command printed "hi".')).toBeVisible();
    await page
      .getByRole('button', { name: /^Worked for/ })
      .last()
      .click();
    await page.getByRole('button', { name: /^Ran/ }).last().click();
    await page
      .getByRole('button', { name: /^Details of/ })
      .last()
      .click();
    const record = page.getByRole('dialog');
    await expect(record.getByText('shell', { exact: true })).toBeVisible();
    await expect(record.getByRole('heading', { name: /^Output/ })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('R5584: reads the earlier version of an answer', async ({ page }) => {
    await page.goto('/#/chat/dm-bolt');
    const composer = page.getByRole('main').getByRole('textbox').last();
    await composer.fill('fixture:textReply');
    await composer.press('Enter');
    const retry = page.getByRole('button', { name: 'Retry', exact: true }).last();
    // The toolbar of an answer shows on hover or focus, and waits until the run is over.
    await expect(page.getByRole('main').getByText('fixture:textReply')).toBeVisible();
    await expect(retry).toBeEnabled();
    await retry.focus();
    await page.keyboard.press('Enter');
    const versions = page.getByRole('group', { name: 'Versions of this answer' });
    await expect(versions.getByText('2 of 2')).toBeVisible();
    await versions.getByRole('button', { name: 'Earlier version' }).click();
    await expect(versions.getByText('1 of 2')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('R5585: finishes a session, opens it again and deletes it', async ({ page }) => {
    await page.goto('/#/chat/s-address');
    const header = page.getByRole('main').getByRole('banner').or(page.locator('main header'));
    const more = header.first().getByRole('button', { name: 'More', exact: true });
    await more.click();
    await page.getByRole('menuitem', { name: 'Finish session' }).click();
    await expect(header.first().getByText('Finished', { exact: true })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await more.click();
    await page.getByRole('menuitem', { name: 'Reopen' }).click();
    await expect(header.first().getByText('Finished', { exact: true })).toHaveCount(0);
    await more.click();
    await page.getByRole('menuitem', { name: 'Delete conversation' }).click();
    const question = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(question.getByText(/erased after 30 days/)).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await question.getByRole('button', { name: 'Delete conversation' }).click();
    await expect(page).toHaveURL(/#\/home/);
  });

  test('the chat shows as much of the work as the person chose, in every conversation', async ({
    page,
  }) => {
    await page.goto('/#/chat/dm-rune?live=off');
    const choose = async (level: RegExp) => {
      await page
        .getByRole('main')
        .getByRole('button', { name: 'More', exact: true })
        .first()
        .click();
      await page.getByRole('menuitem', { name: 'Agent activity' }).click();
      await page.getByRole('menuitemradio', { name: level }).click();
    };
    const work = page.getByRole('log').getByRole('button', { name: /^Working for/ });
    await expect(work).toHaveAttribute('aria-expanded', 'false');
    await expect(work).toContainText('acme.com/blog');
    await choose(/^Compact/);
    await expect(work).not.toContainText('acme.com/blog');
    await choose(/^Verbose/);
    await expect(work).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('CHANGELOG.md').last()).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await page.goto('/#/settings/appearance');
    await expect(
      page
        .getByRole('radiogroup', { name: 'Agent activity' })
        .getByRole('radio', { name: 'Verbose' }),
    ).toBeChecked();
  });

  for (const theme of ['dark', 'light']) {
    test(`R5870: the field of the composer stays one box under the pointer (${theme})`, async ({
      page,
    }) => {
      const fields = [
        ['/chat/dm-nova', () => page.getByRole('main').locator('textarea').last()],
        ['/tasks/task-1', () => page.getByRole('combobox', { name: /Comment or tell/ })],
        ['/automations/auto-1', () => page.getByRole('combobox', { name: 'Instructions' })],
      ] as const;
      for (const [path, find] of fields) {
        await page.goto(`/?theme=${theme}#${path}`);
        const field = find();
        const painted = () =>
          field.evaluate((element) => {
            const style = getComputedStyle(element);
            return [
              style.backgroundColor,
              style.borderTopWidth,
              style.boxShadow,
              style.outlineStyle,
            ];
          });
        const nothing = ['rgba(0, 0, 0, 0)', '0px', 'none', 'none'];
        await expect(field).toBeVisible();
        await field.hover();
        await expect.poll(painted, `${path} under the pointer`).toEqual(nothing);
        await field.focus();
        await expect.poll(painted, `${path} with the keyboard`).toEqual(nothing);
      }
    });
  }

  test('R5580: opens a file that an agent shows', async ({ page }) => {
    await page.goto('/#/chat/dm-sage');
    await page
      .getByRole('main')
      .getByRole('button', { name: /release-notes|\.md/ })
      .first()
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });
});
