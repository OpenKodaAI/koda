import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** Goes to a place without a reload, so that the mock Core keeps its sessions. */
const go = (page: Page, path: string) =>
  page.evaluate((hash) => {
    window.location.hash = hash;
  }, path);

async function play(page: Page, fixture: string) {
  const composer = page.getByPlaceholder(/^(Message|Mensagem para) \w+…/);
  await composer.fill(`fixture:${fixture}`);
  await composer.press('Enter');
}

const card = (page: Page, kind: 'browser' | 'screen' = 'browser') =>
  page.getByRole('group', {
    name: kind === 'browser' ? /· (browser|navegador)$/ : /· (screen of|tela deste)/,
  });

async function allowScreen(page: Page) {
  await page.goto('/#/settings/computer');
  await page.getByRole('switch', { name: 'Let agents control this computer' }).click();
  await page
    .getByRole('button', { name: 'Open system settings: Accessibility permission' })
    .click();
  await expect(page.locator('[data-setting="permissionAccessibility"]')).toContainText('Allowed');
}

test.describe('computer use (L23 §9)', () => {
  test('L23 §9: the live view opens on request, shows its time and words, and closes out of sight', async ({
    page,
  }) => {
    await page.goto('/#/chat/dm-sage');
    await play(page, 'browserPage');
    const session = card(page);
    await expect(session.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(session.getByRole('img', { name: /has open/ })).toHaveCount(0);
    await session.getByRole('button', { name: 'Watch' }).click();
    await expect(session.getByRole('img', { name: /has open/ })).toBeVisible();
    await expect(session.getByText(/^Picture of \d/)).toBeVisible();
    await expect(session.getByText('https://example.com/invoices')).toBeVisible();
    await go(page, '#/settings/computer');
    await expect(page.getByText('Shared profile')).toBeVisible();
    await go(page, '#/chat/dm-sage');
    await expect(card(page).getByRole('button', { name: 'Watch' })).toBeVisible();
    // The keyboard stops it, and nothing asks.
    await card(page).getByRole('button', { name: 'Stop', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(card(page).getByText('You stopped it.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('L23 AC 37: a take-over sends keys to the page, and nothing of them stays in the window', async ({
    page,
  }) => {
    const said: string[] = [];
    page.on('console', (message) => said.push(message.text()));
    await page.goto('/#/chat/dm-sage');
    await play(page, 'takeOver');
    const session = card(page);
    await session.getByRole('button', { name: 'Open the page' }).click();
    await expect(
      session.getByText('Koda records nothing that you type or see here.'),
    ).toBeVisible();
    const surface = session.getByRole('textbox');
    await surface.click({ position: { x: 40, y: 40 } });
    await page.keyboard.type('hunter2-secret');
    await page.keyboard.press('Escape');
    await expect(surface).toBeFocused();
    await expect(surface).toHaveValue('');
    await page.keyboard.press('Shift+Escape');
    await expect(session.getByRole('button', { name: 'I’m done' })).toBeFocused();
    const kept = await page.evaluate(() =>
      JSON.stringify([
        document.documentElement.outerHTML,
        { ...localStorage },
        { ...sessionStorage },
      ]),
    );
    expect(kept).not.toContain('hunter2');
    expect(said.join()).not.toContain('hunter2');
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('main').getByText('Thank you. I can see the invoices now.'),
    ).toBeVisible();
  });

  test('R5225: a question of the page is answered with the keyboard and shows without a serious violation', async ({
    page,
  }) => {
    await page.goto('/#/chat/dm-sage');
    await play(page, 'takeOverAsk');
    const session = card(page);
    await session.getByRole('button', { name: 'Open the page' }).focus();
    await page.keyboard.press('Enter');
    const box = session.getByRole('alertdialog', { name: 'The page asks' });
    await expect(box.getByText('Delete the draft?')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await box.focus();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: 'OK' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(box).toHaveCount(0);
    await expect(session.getByRole('textbox')).toBeFocused();
  });

  test('L23 §9: the person finds a take-over in the inbox', async ({ page }) => {
    await page.goto('/#/chat/dm-sage');
    await play(page, 'takeOver');
    await expect(card(page).getByRole('button', { name: 'Open the page' })).toBeVisible();
    await go(page, '#/inbox');
    await expect(page.getByText('Sage needs you to sign in').first()).toBeVisible();
  });

  test('L23 AC 36: while an agent has the screen, keys answer nothing and a real click does', async ({
    page,
  }) => {
    await allowScreen(page);
    await go(page, '#/chat/dm-sage');
    await play(page, 'screen');
    // The start question comes before the driver, so the keyboard may answer it.
    const main = page.getByRole('main');
    const pinned = main.getByRole('region', { name: 'Sage needs a decision' });
    const answer = pinned.getByRole('button', { name: 'Answer', exact: true });
    const allow = pinned.getByRole('button', { name: 'Allow once' });
    await answer.click();
    await allow.focus();
    await page.keyboard.press('Enter');
    // The second question comes from a session that can press keys itself.
    await expect(pinned.getByText('Allow for this session')).toHaveCount(0);
    await answer.click();
    await expect(pinned.getByText(/Only a click with the mouse/)).toBeVisible();
    await allow.focus();
    await page.keyboard.press('Enter');
    await expect(pinned.getByText(/^Not sent\./)).toBeVisible();
    await page.keyboard.press('1');
    await expect(card(page, 'screen').getByText('Waiting for your answer')).toBeVisible();
    await allow.click({ delay: 30 });
    // The answer is held for the time of Undo.
    await expect(main.getByText('The window is open.')).toBeVisible({ timeout: 20_000 });
  });

  test('L23 AC 40: a profile in use cannot be deleted', async ({ page }) => {
    await page.goto('/#/settings/computer');
    await page.getByRole('button', { name: 'Add profile' }).click();
    await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('Work');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listitem', { name: 'Work' })).toBeVisible();
    await go(page, '#/agents/sage?section=permissions');
    await page.getByRole('combobox', { name: 'Browser profile' }).click();
    await page.getByRole('option', { name: 'Work' }).click();
    await page.getByRole('button', { name: /^Save/ }).click();
    await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(0);
    await go(page, '#/chat/dm-sage');
    await play(page, 'takeOver');
    await expect(card(page).getByRole('button', { name: 'Open the page' })).toBeVisible();
    await go(page, '#/settings/computer');
    const row = page.getByRole('listitem', { name: 'Work' });
    await expect(row.getByText(/Sage uses it now/)).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete Work' })).toBeDisabled();
  });
});

test.describe('without data', () => {
  test.use({ seed: 'empty' });
  test('L23 §5.1: the browser is installed from the settings', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect(page).not.toHaveURL(/#\/welcome$/);
    await go(page, '#/settings/computer');
    await page.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(page.getByText('Ready', { exact: true })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: computer use in ${theme}, ${lang}`, async ({ page }) => {
      const open = lang === 'en' ? 'Open the page' : 'Abrir a página';
      const watch = lang === 'en' ? 'Watch' : 'Assistir';
      await page.goto(`/?theme=${theme}&lang=${lang}#/settings/computer`);
      await page.locator('[data-browser-profile]').first().waitFor();
      expect(await blockingViolations(page)).toEqual([]);
      await go(page, '#/chat/dm-sage');
      await play(page, 'takeOver');
      await card(page).getByRole('button', { name: open }).click();
      await card(page).getByRole('textbox').waitFor();
      expect(await blockingViolations(page)).toEqual([]);
      const done = lang === 'en' ? 'I’m done' : 'Terminei';
      await card(page).getByRole('button', { name: done }).click();
      await play(page, 'browserPage');
      await expect(card(page)).toHaveCount(2, { timeout: 15_000 });
      const second = card(page).last();
      await second.getByRole('button', { name: watch }).click();
      await second.getByRole('img', { name: /has open|abriu/ }).waitFor();
      expect(await blockingViolations(page)).toEqual([]);
    });
