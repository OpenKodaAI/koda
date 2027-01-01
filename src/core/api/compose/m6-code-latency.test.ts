import { summary } from '../../../../test/fixtures/m5-workload';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { localCheckout } from './m6-checkout-fixture';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function scenario() {
  const app = await desktop();
  const { root, worktreeId } = await localCheckout(app, 'sha256', async ({ root, git }) => {
    for (let i = 1; i < 1000; i++) await writeFile(join(root, 'file-' + i), 'original\n');
    await git('add', '--', '.');
    await git('commit', '-m', 'panel baseline');
  });
  const write = (name: string, value: string) => writeFile(join(root, name), value);
  const text = ('a'.repeat(1023) + '\n').repeat(1024);
  expect(Buffer.byteLength(text)).toBe(1048576);
  await write('a.md', text);
  for (let i = 1; i < 1000; i++) await write('file-' + i, 'modified\n');
  return { code: app.client.code, worktreeId };
}
it.runIf(process.env['KODA_PROJECT_BENCH'] === 'local')(
  'L20 §8: deliver the complete status and bounded diff over the composed local RPC client',
  { timeout: 120000 },
  async ({ annotate }) => {
    const { code, worktreeId } = await scenario();
    const statusMs: number[] = [],
      diffMs: number[] = [];
    for (let sample = 0; sample <= 20; sample++) {
      const begin = performance.now();
      const status = await code.sourceControl({ worktreeId });
      const middle = performance.now();
      const diff = await code.diff({ worktreeId, path: 'a.md', staged: false });
      diffMs.push(performance.now() - middle);
      statusMs.push(middle - begin);
      expect(status.changes).toHaveLength(1000);
      expect(status.truncated).toBe(false);
      expect(
        diff.hunks[0]?.lines.some(
          (line) => line.kind === 'add' && line.content === 'a'.repeat(1023),
        ),
      ).toBe(true);
      expect(diff.added).toBeGreaterThan(1000);
      expect(diff.truncated).toBe(true);
    }
    const status = summary(statusMs),
      diff = summary(diffMs);
    await annotate(JSON.stringify({ status, diff, statusMs, diffMs }));
    expect.soft(status.p95).toBeLessThanOrEqual(150);
    expect.soft(diff.p95).toBeLessThanOrEqual(100);
  },
);
