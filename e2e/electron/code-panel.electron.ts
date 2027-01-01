import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { checkoutFixture, writeExactDiff } from '../../test/fixtures/git';
import { summary } from '../../test/fixtures/m5-workload';
import { test } from './desktop';
import { reviewedProject } from './reviewed-project';
import { mainWindow, rpc } from './launch';

type PanelWindow = {
  kodaPanelTest: Pick<KodaClient['code'], 'sourceControl' | 'diff'>;
};

test('L20 §5.5: follow edits in the active worktree without reopening its diff', async ({
  desktop,
}) => {
  const { root } = await checkoutFixture(desktop.homeDir, 'sha256');
  const file = join(root, 'a.md');
  const app = await desktop.launch();
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await rpc(app, 'onboarding.complete', {
    skipped: true,
    idempotencyKey: '01JM0CK00000000000000E2E01',
  });
  const { repoId, worktreeId } = await reviewedProject(app, root);
  expect(await rpc(app, 'code.getRepo', { repoId })).toMatchObject({ trust: 'trusted' });
  await page.reload();
  await page.evaluate((id) => {
    window.location.hash = '#/code/' + id;
  }, repoId);
  await expect
    .poll(() => page.evaluate(() => window.location.hash))
    .toBe('#/code/' + repoId + '/changes/' + worktreeId);
  const clean = page.getByText('Working tree clean', { exact: true });
  await expect(clean).toBeVisible();
  const files = page.getByRole('complementary', { name: '1 changed file' });
  const diff = page.getByRole('region', { name: 'a.md', exact: true });
  await writeFile(file, 'first edit\n');
  await expect(files.getByRole('button', { name: /a\.md/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(diff).toContainText('base');
  await expect(diff).toContainText('first edit');
  const layout = diff.getByRole('radiogroup', { name: 'Diff layout' });
  await layout.getByRole('radio', { name: 'Split' }).click();
  await expect(diff.locator('[data-diff-mode]')).toHaveAttribute('data-diff-mode', 'split');
  // The path, line counts and file size stay unchanged.
  await writeFile(file, 'other edit\n');
  await expect(diff).toContainText('other edit');
  await expect(diff).not.toContainText('first edit');
  await writeFile(file, 'base\n');
  await expect(clean).toBeVisible();
  await expect(page.getByText('No changes.', { exact: true })).toBeVisible();
  await expect(diff).toHaveCount(0);
});

test('L20 §8: measure a thousand changed files and a 1 MiB Git patch at the Electron window', async ({
  desktop,
}) => {
  test.skip(process.env['KODA_PROJECT_BENCH'] !== 'local', 'Opt-in local workload');
  test.setTimeout(120_000);
  const project = await checkoutFixture(desktop.homeDir, 'sha256');
  const { root, git } = project;
  for (let i = 1; i < 1000; i++) await writeFile(join(root, 'file-' + i), 'original\n');
  await git('add', '--', '.');
  await git('commit', '-m', 'panel baseline');
  const app = await desktop.launch();
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys((globalThis as unknown as PanelWindow).kodaPanelTest ?? {}).sort(),
      ),
    )
    .toEqual(['diff', 'sourceControl']);
  const { worktreeId: tree } = await reviewedProject(app, root);
  await writeExactDiff(project);
  for (let i = 1; i < 1000; i++) await writeFile(join(root, 'file-' + i), 'modified\n');

  const samples = await page.evaluate(async (worktreeId) => {
    const { kodaPanelTest: code } = globalThis as unknown as PanelWindow;
    const statusMs: number[] = [],
      diffMs: number[] = [];
    for (let i = 0; i <= 20; i++) {
      const start = performance.now();
      const status = await code.sourceControl({ worktreeId });
      const middle = performance.now();
      const diff = await code.diff({ worktreeId, path: 'a.md', staged: false });
      const end = performance.now();
      const changes = new Set(status.changes.map((change) => change.path));
      if (
        status.truncated ||
        status.changes.length !== 1000 ||
        changes.size !== 1000 ||
        !changes.has('a.md')
      )
        throw new Error('Incomplete status');
      for (let file = 1; file < 1000; file++)
        if (!changes.has('file-' + file)) throw new Error('Missing change');
      const last = diff.hunks[0]?.lines.at(-1);
      if (
        diff.truncated ||
        diff.binary ||
        diff.added !== 1022 ||
        diff.removed !== 1 ||
        last?.kind !== 'add' ||
        last.newNumber !== 1022 ||
        last.content !== 'a'.repeat(1023)
      )
        throw new Error('Incomplete 1 MiB patch');
      statusMs.push(middle - start);
      diffMs.push(end - middle);
    }
    return { statusMs, diffMs };
  }, tree);
  const status = summary(samples.statusMs),
    diff = summary(samples.diffMs);
  process.stdout.write(JSON.stringify({ status, diff, ...samples }) + '\n');
  expect.soft(status.p95).toBeLessThanOrEqual(150);
  expect.soft(diff.p95).toBeLessThanOrEqual(100);
});
