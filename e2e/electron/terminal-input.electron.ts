import { writeFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import type { KodaOutputs } from '@koda/contracts/rpc';
import { checkoutFixture } from '../../test/fixtures/git';
import { test } from './desktop';
import { mainWindow, rpc } from './launch';
import { reviewedProject } from './reviewed-project';

const peer = String.raw`#!/usr/bin/env node
const { stdin, stdout } = process;
const path = require('node:path');
if (!stdin.isTTY || !stdout.isTTY || process.cwd() !== path.join(process.env.HOME, 'repo')) process.exit(2);
let turn = 0;
require('node:readline').createInterface({ input: stdin, terminal: false }).on('line', line => {
  if (line !== 'hello' || turn >= 2) process.exit(3);
  stdout.write('received-' + ++turn + '\n');
});
stdout.write('ready-for-input\n');
`;

async function typeOnce(page: Page, current: string, expected: string) {
  const group = page.getByRole('group', { name: 'terminal-fixture', exact: true });
  const rows = group.getByRole('listitem');
  await expect(rows.filter({ hasText: current })).toHaveCount(1);
  const keyboard = group.locator('textarea.xterm-helper-textarea');
  await expect(keyboard).toBeEditable();
  await keyboard.focus();
  await expect(keyboard).toBeFocused();
  await page.keyboard.type('hello');
  await page.keyboard.press('Enter');
  await expect(rows.filter({ hasText: expected })).toHaveCount(1);
}

test('L20 AC 17: type through the project terminal before and after a renderer reload', async ({
  desktop,
}) => {
  test.skip(process.platform === 'win32', 'The disposable login executable uses POSIX SHELL.');
  const { root } = await checkoutFixture(desktop.homeDir, 'sha256');
  await writeFile(desktop.terminalFixture, peer, { mode: 0o700, flag: 'wx' });
  const app = await desktop.launch({ terminalFixture: true });
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E01',
  });
  const project = await reviewedProject(app, root);
  const list = () =>
    rpc<KodaOutputs['code']['listTerminals']>(app, 'code.listTerminals', {
      worktreeId: project.worktreeId,
    });
  await page.reload();
  await page.evaluate(({ repoId, worktreeId }) => {
    window.location.hash = '#/code/' + repoId + '/terminal?worktree=' + worktreeId;
  }, project);
  const empty = page.getByRole('button', { name: 'No terminals. Click to open one.' });
  try {
    await empty.click();
    await typeOnce(page, 'ready-for-input', 'received-1');
    const [first] = await list();
    if (!first) throw new Error('Missing project terminal');
    expect(first).toMatchObject({ kind: 'user', state: 'running', worktreeId: project.worktreeId });
    await page.reload();
    await typeOnce(page, 'received-1', 'received-2');
    const resumed = await list();
    expect(resumed).toMatchObject([{ id: first.id, state: 'running' }]);
    expect(resumed[0]?.generation).toBe(first.generation);
    await page.getByRole('button', { name: 'Close terminal-fixture', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await list()).toMatchObject([{ id: first.id, state: 'running' }]);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(empty).toBeEnabled();
    expect(await list()).toEqual([]);
  } finally {
    // A live terminal prompts for confirmation on app exit, even after an assertion fails.
    for (const { id } of await list()) await rpc(app, 'code.closeTerminal', { id });
  }
});
