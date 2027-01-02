import { expect, test } from './fixtures';

test('L16 AC 4: sign in again from the Git profile account and keep the drawer', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#/integrations?integration=github&account=gh-maya');
  const drawer = page.getByRole('dialog', { name: 'GitHub', exact: true });
  await expect(drawer).toContainText('@maya-costa');
  await drawer.getByRole('button', { name: 'Reconnect', exact: true }).first().press('Enter');
  const flow = page.getByRole('dialog', { name: 'Reconnect GitHub' });
  await flow.getByRole('radio', { name: /Browser sign-in with a code/ }).check();
  const appId = flow.getByRole('textbox', { name: 'App client ID' });
  const reconnect = flow.getByRole('button', { name: 'Reconnect', exact: true });
  await expect(appId).toHaveAttribute('required', '');
  await reconnect.click();
  await expect(appId).toBeFocused();
  await appId.fill('public-app');
  await reconnect.click();
  const success = page.getByRole('dialog', { name: 'GitHub is connected' });
  await expect(success).toContainText('@maya-costa');
  await success.getByRole('button', { name: 'Done' }).click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Reconnect', exact: true })).toHaveCount(0);
});

test('L16 AC 1: search fallback opens a request link without forwarding the search text', async ({
  page,
}) => {
  await page.goto('/#/integrations');
  await page.getByPlaceholder('Search apps and MCP servers').fill('no_match_private_text');
  await expect(page.getByRole('link', { name: /Request it/i })).toHaveAttribute(
    'href',
    'https://github.com/OpenKodaAI/koda/issues/new',
  );
});

for (const [lang, more, detect, title, accept] of [
  ['en', 'More for Grok Build', 'Check again', 'Enable Grok Build?', 'Accept and enable'],
  [
    'pt-BR',
    'Mais opções de Grok Build',
    'Verificar novamente',
    'Ativar Grok Build?',
    'Aceitar e ativar',
  ],
] as const) {
  test(`L05 §5.3 and L26: confirm CLI activation by keyboard in ${lang}`, async ({ page }) => {
    await page.goto(`/?lang=${lang}#/settings/labs`);
    const row = page.getByRole('region', { name: 'Grok Build' });
    const toggle = row.getByRole('switch', { name: 'Grok Build' });
    const dialog = page.getByRole('dialog', { name: title });
    await row.getByRole('button', { name: more }).press('Enter');
    await page.getByRole('menuitem', { name: detect }).press('Enter');
    // The menu gives the focus back as it goes: a key before that would open it again.
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(row.getByRole('button', { name: more })).toBeFocused();
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
    await dialog.getByRole('button', { name: accept }).press('Enter');
    await expect(toggle).toBeChecked();
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
    await expect(dialog).toBeVisible();
  });
}

test('L16 AC 28: changing the database port cancels consent to unverified TLS', async ({
  page,
}) => {
  await page.goto('/?lang=en#/integrations?integration=postgres');
  const dialog = page.getByRole('dialog', { name: /^Connect Postgres/ });
  const mode = dialog.getByRole('combobox', { name: 'Transport security' });
  await expect(mode).toContainText('verify-full');
  await mode.press('Enter');
  await page.getByRole('option', { name: /without server verification/ }).click();
  await dialog.getByLabel('Database host', { exact: true }).fill('db.example.test');
  const port = dialog.getByLabel('Port', { exact: true });
  await port.fill('5433');
  const waiver = dialog.getByRole('checkbox', { name: /db\.example\.test/ });
  await expect(waiver).toHaveAccessibleName(/5433/);
  const submit = dialog.getByRole('button', { name: 'Continue with Postgres', exact: true });
  await expect(submit).toBeDisabled();
  await waiver.press('Space');
  await expect(waiver).toBeChecked();
  await expect(submit).toBeEnabled();
  await port.fill('5434');
  await expect(waiver).toHaveAccessibleName(/5434/);
  await expect(waiver).not.toBeChecked();
  await expect(submit).toBeDisabled();
});

for (const visited of [false, true]) {
  test(
    'L20 §9.4: assignment opens its task ' + (visited ? 'after a local edit' : 'on first visit'),
    async ({ page }) => {
      const path = '#/code/acme-web/issues?issue=1298';
      const card = page
        .getByRole('region', { name: 'Planned' })
        .getByRole('article')
        .filter({ hasText: 'KODA-44' });
      if (visited) {
        await page.goto('/#/tasks');
        await page.getByRole('button', { name: 'Actions for KODA-44' }).click();
        await page.getByRole('menuitem', { name: 'Move to' }).click();
        await page.getByRole('menuitemradio', { name: 'Planned' }).click();
        await expect(card).toHaveCount(1);
        await page.evaluate((hash) => {
          window.location.hash = hash;
        }, path);
      } else await page.goto('/' + path);
      const title = 'Hero image causes layout shift on mobile';
      const issue = page.getByRole('dialog', { name: '#1298 ' + title, exact: true });
      await issue.getByRole('button', { name: 'Assign to agent' }).click();
      await page.getByRole('menuitem', { name: /Nova/ }).click();
      await expect(issue.getByText('Assigned to Nova')).toBeVisible();
      const worktree = issue.getByRole('link', { name: 'View worktree' });
      await expect(worktree).toHaveAttribute('href', /\/changes\/wtr_/);
      const open = issue.getByRole('link', { name: 'View task' });
      await expect(open).toHaveAttribute('href', /\/tasks\/tsk_/);
      await open.click();
      await expect(issue).toBeHidden();
      await expect(page).toHaveURL(/#\/tasks\/tsk_/);
      const task = page.getByRole('dialog', { name: new RegExp(title) });
      await expect(task).toBeVisible();
      await expect(task).toContainText('Nova');
      // The key of an imported task opens the issue where it lives (06-tasks, Sync).
      await expect(task.getByRole('link', { name: /#1298/ })).toHaveAttribute(
        'href',
        'https://github.com/acme/web/issues/1298',
      );
      await page.keyboard.press('Escape');
      await expect(task).toBeHidden();
      if (visited) await expect(card).toHaveCount(1);
      await expect(page.getByRole('article').filter({ hasText: title })).toHaveCount(1);
    },
  );
}
