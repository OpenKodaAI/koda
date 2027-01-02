import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

/**
 * Key user flows, driven through roles and accessible names only so they survive
 * visual polish. Each test starts from a fresh browser context (clean localStorage).
 */

/** The page landmark. */
const main = (page: Page) => page.getByRole('main').first();

/** Scrolls up to something that was said earlier. A row far from the view is not drawn (R5508). */
async function scrollTo(page: Page, target: Locator) {
  await expect(main(page).getByRole('log')).toBeVisible();
  await expect(async () => {
    await main(page).getByRole('log').hover();
    await page.mouse.wheel(0, -500);
    await expect(target).toBeInViewport({ timeout: 250 });
  }).toPass();
}

test.describe('shell', () => {
  test('collapses and expands the sidebar and one of its sections', async ({ page }) => {
    await page.goto('/#/tasks');
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    // Collapsed, the sidebar becomes an icon rail without the conversation sections.
    const sections = sidebar.getByRole('group', { name: 'Launch' });
    await expect(sections).toBeVisible();

    const toggle = page.getByRole('banner').getByRole('button', { name: 'Toggle sidebar' });
    await toggle.click();
    await expect(sections).toBeHidden();
    await toggle.click();
    await expect(sections).toBeVisible();

    const launch = sidebar.getByRole('group', { name: 'Launch' });
    const section = launch.getByRole('button', { name: 'Toggle Launch' });
    await expect(section).toHaveAttribute('aria-expanded', 'true');
    await expect(launch.getByRole('button', { name: /^Nova / })).toBeVisible();
    await section.click();
    await expect(section).toHaveAttribute('aria-expanded', 'false');
    await expect(launch.getByRole('button', { name: /^Nova / })).toHaveCount(0);
    await section.click();
    await expect(launch.getByRole('button', { name: /^Nova / })).toBeVisible();
  });

  test('opens quick search with the keyboard and goes to a result', async ({ page }) => {
    await page.goto('/#/tasks');
    await expect(main(page).getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');

    const dialog = page.getByRole('dialog', { name: 'Search' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('combobox', { name: 'Search' }).fill('reports');

    const target = dialog.getByRole('option', { name: /Go to Reports/ });
    await expect(target).toBeVisible();
    // Walk the list with the arrow keys until the command is the active option.
    for (let i = 0; i < 10; i++) {
      if ((await target.getAttribute('aria-selected')) === 'true') break;
      await page.keyboard.press('ArrowDown');
    }
    await expect(target).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#\/reports/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
  });
});

test.describe('settings', () => {
  test('another page starts at its top, also after a link into the middle of one', async ({
    page,
  }) => {
    await page.goto('/#/settings/language');
    const title = (name: string) => main(page).getByRole('heading', { name, level: 2 });
    await expect(title('General')).not.toBeInViewport();
    await main(page)
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'This computer' })
      .click();
    await expect(title('This computer')).toBeInViewport();
  });

  test('switches theme and language', async ({ page }) => {
    await page.goto('/#/settings/appearance');
    const html = page.locator('html');
    const themes = main(page).getByRole('radiogroup', { name: 'Theme' });
    await themes.getByRole('radio', { name: 'Dark' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');

    await main(page)
      .getByRole('radiogroup', { name: 'Theme' })
      .getByRole('radio', { name: 'Light' })
      .click();
    await expect(html).toHaveAttribute('data-theme', 'light');

    await main(page)
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'General' })
      .click();
    await main(page).getByRole('combobox', { name: 'Language' }).click();
    await page.getByRole('option', { name: 'Português (Brasil)' }).click();

    await expect(html).toHaveAttribute('lang', 'pt-BR');
    await expect(
      main(page).getByRole('heading', { level: 1, name: 'Configurações' }),
    ).toBeVisible();
  });
});

test.describe('agents', () => {
  test("opens an agent's editor and changes section", async ({ page }) => {
    await page.goto('/#/agents');
    await main(page)
      .getByRole('link', { name: /^Nova / })
      .click();
    await expect(page).toHaveURL(/#\/agents\/nova/);

    const nav = main(page).getByRole('navigation', { name: 'Agent settings' });
    await nav.getByRole('button', { name: 'Brain' }).click();
    await expect(main(page).getByRole('heading', { level: 2, name: 'Brain' })).toBeVisible();
    await expect(main(page).getByRole('region', { name: 'Model' }).first()).toBeVisible();
  });

  test("the editor's Chat button opens the agent's own direct chat", async ({ page }) => {
    await page.goto('/#/agents/rune');
    await main(page).getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(page).toHaveURL(/#\/chat\/dm-rune$/);
  });

  test('/agents/new resumes the saved draft (agents.draft)', async ({ page }) => {
    await page.goto('/#/agents/new');
    const name = main(page).getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Drafty');
    await expect(main(page).getByText('Draft saved', { exact: true })).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = '#/agents';
    });
    await expect(page).toHaveURL(/#\/agents$/);
    await expect(
      main(page).getByRole('heading', { level: 1, name: 'Agents', exact: true }),
    ).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = '#/agents/new';
    });
    await expect(name).toHaveValue('Drafty');
  });

  test('one sentence is enough for a new agent, and the rest can be changed', async ({ page }) => {
    await page.goto('/#/agents/new');
    await expect(main(page).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(/.+/);
    const what = main(page).getByRole('textbox', { name: 'What it does', exact: true });
    await expect(what).toBeFocused();
    await main(page).getByRole('button', { name: 'Triage bugs', exact: true }).click();
    await expect(what).toHaveValue(/Sorts new bugs/);

    // The model line says what is chosen, and opens to change it.
    const model = main(page).getByRole('button', { name: /^Model/ });
    await model.click();
    await main(page).getByRole('combobox', { name: 'Model' }).click();
    await page.getByRole('option', { name: /GPT-6 mini/ }).click();
    await expect(model).toContainText('GPT-6 mini');
    await expect(model.locator('[data-model] svg')).toBeVisible();

    const tools = main(page).getByRole('button', { name: /^Tools/ });
    await expect(tools.getByRole('img', { name: 'GitHub' })).toBeVisible();
    await tools.click();
    await main(page).getByRole('combobox', { name: 'Access to Slack' }).click();
    await page.getByRole('option', { name: 'Read & write' }).click();
    await expect(tools.getByRole('img', { name: 'Slack' })).toBeVisible();

    await main(page)
      .getByRole('button', { name: /^Create agent/ })
      .click();
    await expect(page).toHaveURL(/chat\/cnv_/);
    await expect(main(page).getByRole('textbox', { name: /^Message / })).toBeVisible();
  });
});

test.describe('templates', () => {
  test('saves an agent as a template, renames it and starts a new agent from it', async ({
    page,
  }) => {
    await page.goto('/#/agents/rune');
    await main(page).getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Save as template' }).click();
    const save = page.getByRole('dialog', { name: 'Save as template' });
    await save.getByRole('textbox', { name: 'Template name' }).fill('Checkout fixer');
    await save.getByRole('button', { name: 'Save template' }).click();
    await expect(save).toBeHidden();

    await page.goto('/#/agents');
    await main(page).getByRole('tab', { name: 'Templates' }).click();
    const list = main(page).getByRole('list', { name: 'Saved templates' });
    // Newest first.
    await expect(list.getByRole('article').first()).toContainText('Checkout fixer');

    await list.getByRole('button', { name: 'More for Checkout fixer' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename template' });
    await rename.getByRole('textbox', { name: 'Template name' }).fill('Checkout guard');
    await rename.getByRole('button', { name: 'Rename' }).click();
    await expect(list.getByRole('article').first()).toContainText('Checkout guard');

    await list.getByRole('link', { name: 'Use Checkout guard' }).click();
    await expect(page).toHaveURL(/#\/agents\/new\?template=/);
    // The template fills the form.
    await expect(main(page).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
      'Checkout guard',
    );
    await expect(main(page).getByRole('textbox', { name: 'Role', exact: true })).toHaveValue(
      'Builder',
    );
    await expect(main(page).locator('[data-model]')).toHaveAttribute('data-model', /.+/);
  });

  test('deletes every template, shows the empty state, and undo restores one', async ({ page }) => {
    await page.goto('/#/agents');
    await main(page).getByRole('tab', { name: 'Templates' }).click();
    const list = main(page).getByRole('list', { name: 'Saved templates' });
    await expect(list.getByRole('article').first()).toBeVisible();
    const count = await list.getByRole('article').count();
    let last = '';
    for (let i = 0; i < count; i++) {
      const more = list.getByRole('button', { name: /^More for / }).first();
      last = ((await more.getAttribute('aria-label')) ?? '').replace('More for ', '');
      await more.click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await page
        .getByRole('dialog', { name: `Delete “${last}”?` })
        .getByRole('button', { name: 'Delete' })
        .click();
      await expect(list.getByRole('button', { name: `More for ${last}` })).toHaveCount(0);
    }
    await expect(main(page).getByText('No saved templates yet')).toBeVisible();

    await page.getByRole('button', { name: 'Undo' }).last().click();
    await expect(
      main(page).getByRole('list', { name: 'Saved templates' }).getByRole('article'),
    ).toHaveCount(1);
    await expect(main(page).getByRole('list', { name: 'Saved templates' })).toContainText(last);
  });
});

test.describe('live agents', () => {
  /** Rune's avatar in the sidebar. */
  const runeMood = (page: Page) =>
    page
      .getByRole('complementary', { name: 'Sidebar' })
      .getByRole('button', { name: /^Rune/ })
      .first()
      .locator('svg[data-mood]');

  test('a DM reply drives the agent in the sidebar, then it settles', async ({ page }) => {
    await page.goto('/#/chat/dm-rune');
    const mood = runeMood(page);
    await expect(mood).toHaveAttribute('data-mood', /.+/);
    await page.getByPlaceholder(/^Message Rune/).fill('Can you look at the flaky test?');
    await page.keyboard.press('Enter');
    // While the reply plays the avatar speaks (after thinking and any tool work)…
    await expect(mood).toHaveAttribute('data-mood', 'speaking');
    // …then it shows done for a moment and rests, instead of jumping back to a stored mood.
    await expect(mood).toHaveAttribute('data-mood', 'success');
    await expect(mood).toHaveAttribute('data-mood', 'idle', { timeout: 10_000 });
  });

  test.describe('with the activity simulator on', () => {
    test.use({ live: 'on' });

    test('agents in the sidebar change state on their own', async ({ page }) => {
      await page.goto('/#/tasks');
      const avatars = page
        .getByRole('complementary', { name: 'Sidebar' })
        .locator('svg[data-mood]');
      await expect(avatars.first()).toBeVisible();
      const read = () => avatars.evaluateAll((els) => els.map((el) => el.dataset.mood ?? ''));
      const before = await read();
      await expect
        .poll(async () => (await read()).some((mood, i) => mood !== before[i]), {
          timeout: 15_000,
        })
        .toBe(true);
    });
  });
});

test.describe('chat on the Core (sessions.send, runs, approvals)', () => {
  const box = (page: Page) => page.getByPlaceholder(/^Message Sage/);

  test('Enter sends and the reply streams in; Stop ends a long one', async ({ page }) => {
    await page.goto('/#/chat/dm-sage');
    await box(page).fill('fixture:textReply');
    await page.keyboard.press('Enter');
    await expect(main(page).getByText('Hello! How can I help?')).toBeVisible();
    await expect(box(page)).toHaveValue('');

    await box(page).fill('fixture:longReply');
    await page.keyboard.press('Enter');
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  });

  test('a message sent while a reply runs waits above the composer, then runs', async ({
    page,
  }) => {
    await page.goto('/#/chat/dm-sage');
    await box(page).fill('fixture:longReply');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await box(page).fill('fixture:textReply');
    await page.keyboard.press('Enter');
    await expect(main(page).getByText('Queued', { exact: true })).toBeVisible();
    // The queue is served in turn: the second reply arrives once the first is over.
    await expect(main(page).getByText('Hello! How can I help?')).toBeVisible({ timeout: 30_000 });
    await expect(main(page).getByText('Queued', { exact: true })).toBeHidden();
  });

  test('what floats over the composer takes no room in the conversation', async ({ page }) => {
    await page.goto('/#/chat/dm-sage');
    const view = page
      .getByRole('log')
      .locator('xpath=ancestor::*[@data-radix-scroll-area-viewport]');
    const places = async () => [
      await view.boundingBox(),
      await page.getByText('Perfect, thanks.').boundingBox(),
      await box(page).boundingBox(),
    ];
    await box(page).fill('fixture:writeNeedsApproval');
    await box(page).press('Enter');
    const message = page.getByRole('article').last();
    await expect(message.getByText('I will write the file.')).toBeVisible();
    const before = await places();
    const card = page.getByRole('region', { name: /needs a decision/ });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Answer' }).click();
    await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
    await page.waitForTimeout(400);
    expect(await places()).toEqual(before);
    // The last words lie under the open card, and a scroll still brings them out.
    const words = message.getByText('I will write the file.');
    await page.getByText('Perfect, thanks.').hover();
    await page.mouse.wheel(0, 2_000);
    await expect
      .poll(async () => {
        const [line, over] = [await words.boundingBox(), await card.boundingBox()];
        return (line?.y ?? 0) + (line?.height ?? 0) <= (over?.y ?? 0);
      })
      .toBe(true);
  });

  test('an approval waits in the pending card; Allow once lets the run finish', async ({
    page,
  }) => {
    await page.goto('/#/chat/dm-sage');
    await box(page).fill('fixture:writeNeedsApproval');
    await page.keyboard.press('Enter');
    const card = page.getByLabel(/Sage needs a decision/);
    await expect(card.getByText('Allow write_file?')).toBeVisible();
    await expect(card.getByText(/Expires in/)).toBeVisible();
    await card.getByRole('button', { name: 'Answer' }).click();
    await page.getByRole('button', { name: /Allow once/ }).click();
    // The answer is final in the Core, so it waits the undo window; Undo takes it back (L06 §5.11.1).
    await expect(card.getByRole('button', { name: 'Undo' })).toBeVisible();
    await card.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('button', { name: /Allow once/ })).toBeVisible();
    await page.getByRole('button', { name: /Allow once/ }).click();
    // Sent when the window closes; the run then finishes.
    await expect(main(page).getByText('Done: notes.md is written.')).toBeVisible({
      timeout: 30_000,
    });
    await expect(card).toBeHidden();
  });

  test('the kill switch pauses a run and releasing it asks first', async ({ page }) => {
    await page.goto('/#/chat/dm-sage');
    await box(page).fill('fixture:longReply');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Kill switch', exact: true }).click();
    await page.getByRole('button', { name: 'Pause everything' }).click();
    await expect(main(page).getByRole('status').getByText('This run is paused')).toBeVisible();
    await page.getByRole('button', { name: /Kill switch on/ }).click();
    await page.getByRole('button', { name: 'Release', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/Nothing resumes by itself/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Release', exact: true }).click();
    await expect(dialog).toBeHidden();
    // Releasing resumes nothing by itself: the run is still paused until Resume.
    await main(page).getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible({
      timeout: 30_000,
    });
  });
});

test.describe('chat blocks', () => {
  test('answers a decision box', async ({ page }) => {
    await page.goto('/#/chat/dm-rune');
    const decision = main(page)
      .getByRole('group', { name: 'Delete the legacy /plans page?' })
      .first();
    await scrollTo(page, decision);
    await decision.getByRole('button', { name: /Keep a redirect/ }).click();
    await expect(main(page).getByText('You chose').first()).toBeVisible();
    await expect(
      main(page).getByRole('strong').filter({ hasText: 'Keep a redirect' }),
    ).toBeVisible();
  });

  test('submits a form block', async ({ page }) => {
    await page.goto('/#/chat/dm-rune');
    const form = main(page).getByRole('form', { name: 'Launch details for the pricing page' });
    await scrollTo(page, form);
    await form.getByRole('textbox', { name: 'Headline' }).fill('Pricing for every team');
    await form.getByRole('textbox', { name: 'Launch date' }).fill('2026-12-12');
    await form.getByRole('button', { name: 'Send details' }).click();

    await expect(main(page).getByText('Launch details for the pricing page · sent')).toBeVisible();
    await expect(
      main(page).getByRole('definition').filter({ hasText: 'Pricing for every team' }),
    ).toBeVisible();
  });
});

test.describe('code', () => {
  test('toggles the diff between unified and split', async ({ page }) => {
    await page.goto('/#/code/acme-web/changes/wt-checkout');
    const layout = main(page).getByRole('radiogroup', { name: 'Diff layout' });
    const diff = main(page).locator('[data-diff-mode]');

    await expect(layout.getByRole('radio', { name: 'Unified' })).toBeChecked();
    await expect(diff).toHaveAttribute('data-diff-mode', 'unified');

    await layout.getByRole('radio', { name: 'Split' }).click();
    await expect(layout.getByRole('radio', { name: 'Split' })).toBeChecked();
    await expect(diff).toHaveAttribute('data-diff-mode', 'split');

    await layout.getByRole('radio', { name: 'Unified' }).click();
    await expect(diff).toHaveAttribute('data-diff-mode', 'unified');
  });

  test('counts a pull request opened from Changes in the Pull requests tab', async ({ page }) => {
    await page.goto('/#/code/acme-internal/changes/wt-handoff');
    const pulls = main(page)
      .getByRole('tablist', { name: 'Project sections' })
      .getByRole('tab', { name: /Pull requests/ });
    await expect(pulls).toBeVisible();
    const before = Number((await pulls.textContent())?.match(/\d+/)?.[0] ?? 0);

    const stageAll = main(page).getByRole('button', { name: 'Stage all files' });
    if (await stageAll.isVisible()) await stageAll.click();
    await main(page).getByRole('textbox', { name: 'Commit message' }).fill('Summarize handoff');
    await main(page)
      .getByRole('button', { name: /^Commit \d/ })
      .click();
    await main(page)
      .getByRole('button', { name: /^Push \d/ })
      .click();
    await main(page).getByRole('button', { name: 'Create pull request' }).click();
    await expect(main(page).getByRole('button', { name: /^View pull request/ })).toBeVisible();
    await expect(pulls).toContainText(String(before + 1));
  });
});

test.describe('git profiles', () => {
  test('adds a profile in settings and a project commits as it', async ({ page }) => {
    await page.goto('/#/settings/git');
    await main(page).getByRole('button', { name: 'Add profile' }).click();

    const dialog = page.getByRole('dialog', { name: 'Add profile' });
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Side project');
    await dialog.getByRole('textbox', { name: 'Author name' }).fill('Maya Side');
    await dialog.getByRole('textbox', { name: 'Author email' }).fill('maya@side.dev');
    await dialog.getByRole('button', { name: 'Add profile' }).click();
    await expect(dialog).toBeHidden();
    await expect(main(page).getByText('Side project')).toBeVisible();

    // Same document: the profile lives in memory, so move with the hash, not a reload.
    await page.evaluate(() => {
      window.location.hash = '#/code/acme-web/changes/wt-checkout';
    });
    await expect(main(page).getByText('Committing as Maya Costa')).toBeVisible();
    await main(page)
      .getByRole('button', { name: /change Git profile/ })
      .first()
      .click();
    await page.getByRole('menuitemradio', { name: /Side project/ }).click();

    await expect(main(page).getByText('Committing as Maya Side')).toBeVisible();
    await expect(page.getByText('acme/web now uses Side project')).toBeVisible();
  });
});

test.describe('closing round', () => {
  test('mentions an agent in automation instructions', async ({ page }) => {
    await page.goto('/#/automations/auto-1');
    const field = main(page).getByRole('combobox', { name: 'Instructions' });
    await field.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' @Ech');
    await page.getByRole('option', { name: /Echo/ }).first().click();
    await expect(field).toHaveValue(/@Echo\s*$/);
    // Backspace takes the whole mention, never half of it.
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect(field).not.toHaveValue(/@Ech/);
  });

  test('stages files and links while creating an agent and explains deferred connections', async ({
    page,
  }) => {
    await page.goto('/#/agents/new');
    await main(page).getByRole('textbox', { name: 'Name', exact: true }).fill('Iris');
    await main(page)
      .getByRole('textbox', { name: 'What it does', exact: true })
      .fill('Reviews pull requests');
    await main(page)
      .getByRole('button', { name: /^Documents/ })
      .click();

    await main(page)
      .getByRole('button', { name: /^Notion/ })
      .click();
    // Account selection needs a saved agent and an integration connection (L16).
    const dialog = page.getByRole('dialog', { name: 'Notion' });
    await expect(dialog).toContainText('Connect this source after creating the agent.');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const link = main(page).getByRole('textbox', { name: 'Link to a page or doc' });
    await link.fill('https://example.test/reference');
    await main(page).getByRole('button', { name: 'Add link', exact: true }).click();
    const files = main(page).locator('input[type=file]').last();
    const selection = page.getByRole('dialog', { name: 'Read files' });
    await files.setInputFiles(
      Array.from({ length: 201 }, (_, i) => ({
        name: 'note' + i + '.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('note'),
      })),
    );
    await expect(selection.getByRole('alert')).toHaveText('Choose up to 200 files at a time.');
    await selection.getByRole('button', { name: 'Cancel', exact: true }).click();
    await files.setInputFiles({
      name: 'notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Review guide'),
    });
    await selection.getByRole('button', { name: 'Add files' }).click();
    const list = main(page).getByRole('list', { name: 'Knowledge', exact: true });
    await expect(list).toContainText('notes.md');
    await expect(list).toContainText('example.test/reference');
    await main(page)
      .getByRole('button', { name: /^Create agent/ })
      .click();
    // The conversation with the new agent opens; the name in its title leads to the agent.
    await expect(page).toHaveURL(/chat\/cnv_/);
    const name = main(page).locator('a[href^="#/agents/agt_"]').first();
    const address = await name.getAttribute('href');
    await page.evaluate((to) => void (window.location.hash = `${to}?section=knowledge`), address);
    const expectKnowledge = async () => {
      await expect(list).toContainText('notes.md');
      await expect(list).toContainText('example.test/reference');
    };
    await expectKnowledge();
    const original = page.url();
    await main(page).getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(page).toHaveURL(/agents\/[^/?]+\?section=identity/);
    const nav = main(page).getByRole('navigation', { name: 'Agent settings' });
    await nav.getByRole('button', { name: 'Knowledge' }).click();
    await expectKnowledge();
    expect(page.url()).not.toBe(original);
  });

  test('picks a model and the maximum effort in the composer', async ({ page }) => {
    await page.goto('/#/chat/dm-nova');
    const model = main(page).getByRole('combobox', { name: 'Model' });
    await model.click();
    await page.getByRole('option', { name: /Claude Sonnet 5.5/ }).click();
    await expect(model).toContainText('Claude Sonnet 5.5');

    await model.click();
    const effort = page.getByRole('slider', { name: 'Effort' });
    await effort.focus();
    await page.keyboard.press('End');
    await expect(effort).toHaveAttribute('aria-valuetext', 'Max');
    await page.keyboard.press('Escape');
    await expect(model).toContainText(/max/i);
  });

  test('"Sign in again" on a Git profile opens the account in Integrations', async ({ page }) => {
    await page.goto('/#/settings/git');
    await main(page).getByRole('link', { name: 'Sign in again' }).click();
    await expect(page).toHaveURL(/#\/integrations/);
    const drawer = page.getByRole('dialog').first();
    await expect(drawer).toContainText('@maya-costa');
    await expect(drawer.getByRole('button', { name: /Reconnect/ }).first()).toBeVisible();
  });
});

test.describe('tasks', () => {
  test('moves a task with its "Move to" menu', async ({ page }) => {
    await page.goto('/#/tasks');
    const card = (column: string) =>
      main(page)
        .getByRole('region', { name: column })
        .getByRole('article')
        .filter({ hasText: 'KODA-44' });
    await expect(card('Needs you')).toHaveCount(1);

    await main(page).getByRole('button', { name: 'Actions for KODA-44' }).click();
    await page.getByRole('menuitem', { name: 'Move to' }).click();
    await page.getByRole('menuitemradio', { name: 'Planned' }).click();

    await expect(card('Planned')).toHaveCount(1);
    await expect(card('Needs you')).toHaveCount(0);
  });

  test('opens the new task dialog from /tasks?new=1', async ({ page }) => {
    await page.goto('/#/tasks?new=1');
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Title' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
