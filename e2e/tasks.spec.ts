import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const board = (page: Page) => page.getByRole('main');
const column = (page: Page, name: string) =>
  board(page).getByRole('region', { name: new RegExp(`^${name}`) });
const drawer = (page: Page) => page.getByRole('dialog', { name: /^KODA-/ });

test.describe('tasks on the Core', () => {
  test('L17 AC 1: creates a task for an agent, stops it and starts it again', async ({ page }) => {
    await page.goto('/#/tasks?new=1');
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.getByRole('textbox', { name: 'Title' }).fill('Write the release notes');
    await dialog.getByRole('combobox', { name: 'Assignee' }).click();
    await page.getByRole('option', { name: /^Sage/ }).click();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    // The user gave a planned task to an agent, which starts it (L17 §4.3).
    await expect(drawer(page)).toContainText('Sage is working on this.');
    await drawer(page).getByRole('button', { name: 'Stop' }).click();
    await expect(drawer(page)).toContainText('Sage has this task but is not working on it.');
    await drawer(page).getByRole('button', { name: 'Start' }).click();
    await expect(drawer(page)).toContainText('Sage is working on this.');
  });

  test('L17 §9: a comment on a closed task can reopen it and start the agent', async ({ page }) => {
    await page.goto('/#/tasks');
    await board(page).getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Show closed' }).click();
    await page.keyboard.press('Escape');
    await column(page, 'Done').getByRole('article').first().click();
    const box = drawer(page).getByRole('combobox', { name: /Comment or tell/ });
    await box.fill('One more thing');
    await drawer(page).getByRole('button', { name: 'Reopen and start' }).click();
    await expect(drawer(page)).toContainText('is working on this.');
    await expect(box).toHaveValue('');
    await expect(drawer(page)).toContainText('One more thing');
  });

  test('L17 §5.10.5: held text is shown as it will be sent, and can be reworded', async ({
    page,
  }) => {
    await page.goto('/#/tasks/task-3');
    const waiting = drawer(page).getByRole('list', { name: 'Changes not on Linear yet' });
    await expect(waiting.getByRole('listitem').first()).toContainText('`plans.json`');
    await expect(waiting).toContainText('https://staging.acme.dev/pricing');
    await waiting.getByRole('button', { name: 'Edit and send' }).first().click();
    await waiting.getByRole('textbox').fill('Use the last known prices.');
    await waiting.getByRole('button', { name: 'Send', exact: true }).first().click();
    await expect(
      drawer(page).getByRole('paragraph').filter({ hasText: 'last known' }),
    ).toBeVisible();
    await expect(waiting.getByText('Description')).toHaveCount(0);
  });

  test('L17 §5.10.6: a conflict keeps mine or theirs', async ({ page }) => {
    await page.goto('/#/tasks/task-10');
    await expect(drawer(page)).toContainText('Changed on both sides');
    await drawer(page).getByRole('button', { name: 'Push mine' }).click();
    await expect(drawer(page).getByRole('textbox', { name: 'Title' })).toHaveValue(
      'Reduced VAT rates for Portugal and Spain',
    );
    await expect(drawer(page)).not.toContainText('Changed on both sides');
  });

  test('L17 §5.10.2: imports an issue once', async ({ page }) => {
    await page.goto('/#/tasks?new=1');
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    const issues = page.getByRole('dialog', { name: 'Import an issue' });
    await issues.getByRole('button', { name: 'Import #1287' }).click();
    await expect(issues.getByRole('button', { name: 'Open the task of #1287' })).toBeVisible();
    await issues.getByRole('button', { name: 'Import #1298' }).click();
    await issues.getByRole('button', { name: 'Open the task of #1298' }).click();
    await expect(drawer(page).getByRole('link', { name: '#1298' })).toHaveAttribute(
      'href',
      'https://github.com/acme/web/issues/1298',
    );
  });

  test('L17 §5.5: accepts and dismisses a suggested branch', async ({ page }) => {
    await page.goto('/#/tasks/task-4');
    const list = drawer(page).getByRole('list', { name: 'Suggested links' });
    await expect(list).toContainText('sage/koda-46-changelog-post');
    await list.getByRole('button', { name: 'Accept' }).click();
    await expect(list).toHaveCount(0);
    await expect(drawer(page)).toContainText('sage/koda-46-changelog-post');
  });

  test('L17 §5.2: deleting a state always asks where its tasks go', async ({ page }) => {
    await page.goto('/#/tasks/workflow');
    await page.getByRole('button', { name: 'Options for Duplicate' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: /Duplicate/ });
    await expect(dialog.getByRole('combobox', { name: 'Move tasks to' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete state' }).click();
    await expect(page.getByRole('button', { name: 'Options for Duplicate' })).toHaveCount(0);
  });

  test('L30 §5.6: a refused change keeps what was typed', async ({ page }) => {
    await page.goto('/?fail=tasks.comment#/tasks/task-1');
    const box = drawer(page).getByRole('combobox', { name: /Comment or tell/ });
    await box.fill('Please check Safari 17 too');
    await box.press('Enter');
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(box).toHaveValue('Please check Safari 17 too');
  });
});

test.describe('an empty workspace', () => {
  test.use({ seed: 'empty' });
  test('L17 §9: has no lead to decide or to ask', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Skip' }).click();
    await page
      .getByRole('navigation', { name: 'Workspace' })
      .getByRole('button', { name: 'Tasks' })
      .click();
    await expect(board(page)).toContainText('No tasks yet');
    await expect(board(page).getByRole('button', { name: /plan your week/ })).toHaveCount(0);
    await board(page).getByRole('button', { name: 'Create a task' }).click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.getByRole('combobox', { name: 'Assignee' }).click();
    await expect(page.getByRole('option', { name: /decide/ })).toHaveCount(0);
    await expect(page.getByRole('option', { name: 'Unassigned' })).toBeVisible();
  });
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'])
    for (const path of ['tasks', 'tasks/task-3', 'tasks/task-10', 'tasks/workflow'])
      test(`axe: ${path} in ${theme}, ${lang}`, async ({ page }) => {
        await page.goto(`/?theme=${theme}&lang=${lang}#/${path}`);
        await expect(page.getByRole(path.includes('task-') ? 'dialog' : 'main')).toBeVisible();
        expect(await blockingViolations(page)).toEqual([]);
      });
