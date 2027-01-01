import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { textReply, toolCall } from '../pwa/model';
import type { FlowCore } from './core';

/** The core flows of L28 §5.1. Each one ends with what the page shows after the Core changed it. */

const PEER = resolve(import.meta.dirname, '../../test/fixtures/mcp-launch/contract-peer.mjs');
const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** The app on a page, with the Core behind it. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(`/?core=attach&lang=en#${path}`);
  await expect(main(page)).toBeVisible({ timeout: 60_000 });
}

export async function chatWithApproval(page: Page, core: FlowCore): Promise<void> {
  const { agent, conversationId } = core.seed;
  core.replies.push(
    toolCall('write_file', { path: 'notes.md', content: '# Notes\n' }),
    textReply(['The notes are written.']),
  );
  await open(page, `/chat/${conversationId}`);
  await page.getByPlaceholder(new RegExp(`^Message ${agent.name}`)).fill('Write my notes');
  await page.keyboard.press('Enter');
  const card = page.getByLabel(new RegExp(`${agent.name} needs a decision`));
  await expect(card.getByText('Allow write_file?')).toBeVisible();
  const file = join(core.dirs.home, 'Koda/agents', agent.name.toLowerCase(), 'notes.md');
  expect(existsSync(file)).toBe(false);
  await card.getByRole('button', { name: 'Answer' }).click();
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(main(page).getByText('The notes are written.')).toBeVisible({ timeout: 30_000 });
  await expect(card).toBeHidden();
  expect(readFileSync(file, 'utf8')).toBe('# Notes\n');
}

export async function tasks(page: Page, core: FlowCore): Promise<void> {
  await open(page, '/tasks?new=1');
  const dialog = page.getByRole('dialog', { name: 'New task' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Water the plants');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toBeHidden();
  const title = "select count(*) as n from tasks where title = 'Water the plants'";
  expect(core.rows(title)).toEqual([{ n: 1 }]);
  await expect(
    main(page).getByRole('article').filter({ hasText: 'Water the plants' }),
  ).toBeVisible();
}

export async function integrations(page: Page, core: FlowCore): Promise<void> {
  await open(page, '/integrations');
  await button(page, 'Add MCP server').press('Enter');
  const dialog = page.getByRole('dialog');
  await button(page, 'Fill in by hand').click();
  await dialog.getByLabel('Name', { exact: true }).fill('reports');
  await dialog.getByLabel('Command', { exact: true }).fill(process.execPath);
  await button(page, 'Advanced').click();
  await dialog.getByLabel('Working directory', { exact: true }).fill(core.dirs.home);
  await button(page, 'Add argument').click();
  await dialog.getByLabel('Argument 1', { exact: true }).fill(PEER);
  await button(page, 'Test connection').click();
  await button(page, 'Allow one test').click();
  await expect(dialog.getByText(/Connected ·/)).toBeVisible({ timeout: 30_000 });
  await button(page, 'Add server').click();
  await expect(dialog).toBeHidden();
  await page.getByLabel('Search apps and MCP servers').fill('reports');
  await button(page, 'Review').click();
  await button(page, 'Allow this configuration').click();
  await button(page, 'Preview tools').click();
  await expect(dialog.getByRole('strong').filter({ hasText: /^inspect$/ })).toBeVisible({
    timeout: 30_000,
  });
  await dialog.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(dialog.getByText('Approved', { exact: true })).toBeVisible();
  expect(core.rows("select enabled from mcp_servers where name = 'reports'")).toEqual([
    { enabled: 1 },
  ]);
}

export async function codeChanges(page: Page, core: FlowCore): Promise<void> {
  const { repo } = core.seed;
  await open(page, `/code/${repo.id}/changes/${repo.worktreeId}`);
  await expect(main(page).getByText('the second line')).toBeVisible();
  await main(page).getByRole('button', { name: 'Stage all files' }).click();
  await main(page).getByRole('textbox', { name: 'Commit message' }).fill('Add a line');
  await main(page)
    .getByRole('button', { name: /^Commit \d/ })
    .click();
  await expect(main(page).getByText('the second line')).toBeHidden();
  // The lines go when the files are staged, and the commit follows.
  const head = () =>
    execFileSync('git', ['log', '-1', '--format=%s %an'], { cwd: repo.path }).toString();
  await expect.poll(head).toBe('Add a line Ada\n');
}

export async function settings(page: Page, core: FlowCore): Promise<void> {
  await open(page, '/settings/appearance');
  const themes = main(page).getByRole('radiogroup', { name: 'Theme' });
  await themes.getByRole('radio', { name: 'Dark' }).click();
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect
    .poll(() => core.rows("select value from device_settings where key = 'theme'"))
    .toEqual([{ value: '"dark"' }]);
  // A page that starts again has it from the Core.
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark', { timeout: 60_000 });
}
