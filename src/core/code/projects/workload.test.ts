import { readdir, readFile, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, describe } from 'vitest';
import { record } from '../../../../test/fixtures/perf-record';
import { migratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { fixture } from './fixture';
import { checkpoints } from './checkpoints';
describe.each(['sha1', 'sha256'] as const)('%s W-repo', (format) => {
  it.runIf(process.env['KODA_PROJECT_BENCH'] === 'local')(
    'L20 AC 26 / L27 AC 12: 100k tracked files and three 20 MiB exclusions',
    { timeout: 180000 },
    async ({ onTestFinished, annotate }) => {
      const t = migratedTestDb();
      onTestFinished(() => t.close());
      const { deps, copy, root, git } = await fixture(t, format);
      const sample = Buffer.alloc(10240, 97);
      await writeFile(join(root, 'a.md'), sample);
      const oid = await git('hash-object', '-w', 'a.md');
      const name = (i: number) => 'd' + Math.floor(i / 1000) + '/f' + i;
      const lines = Array.from(
        { length: 99999 },
        (_, i) => '100644 ' + oid + '\t' + name(i) + '\0',
      ).join('');
      await deps.git.run({
        cwd: root,
        argv: ['update-index', '-z', '--index-info'],
        stdin: Buffer.from(lines),
        signal: new AbortController().signal,
      });
      await deps.git.run({
        cwd: root,
        argv: ['checkout-index', '--index', '-z', '--stdin'],
        stdin: Buffer.from(Array.from({ length: 99999 }, (_, i) => name(i) + '\0').join('')),
        signal: new AbortController().signal,
      });
      await git('add', 'a.md');
      await git('commit', '-m', 'fixture');
      for (let i = 0; i < 2200; i += 50) {
        await Promise.all(
          Array.from({ length: 50 }, (_, j) =>
            writeFile(join(root, i + j < 2000 ? name(i + j) : 'extra' + (i + j)), 'edited'),
          ),
        );
      }
      for (const path of ['x', 'y', 'z']) {
        await writeFile(join(root, path), '');
        await truncate(join(root, path), 20971520);
      }
      await git('status', '--short');
      const cp = checkpoints({ ...deps, clock: realClock }, () => copy);
      const index = join(root, '.git', 'index');
      const before = await readFile(index);
      const head = await git('rev-parse', 'HEAD');
      const sessionId = t.ids.next('ses');
      const samples: number[] = [];
      let skipped = 0;
      for (let i = 0; i <= 20; i++) {
        const started = performance.now();
        const result = await cp.createCheckpoint(copy.worktreeId, {
          sessionId,
          label: 'run-start',
        });
        samples.push(performance.now() - started);
        skipped = result.skipped.length;
        expect(result.skipped).toEqual(
          ['x', 'y', 'z'].map((path) => ({ path, size: 20 * 1024 * 1024 })),
        );
        expect(await git('ls-tree', result.treeSha, '--', 'x', 'y', 'z')).toBe('');
        const changed = await git(
          'diff-tree',
          '-r',
          '--no-commit-id',
          '--name-only',
          head,
          result.treeSha,
        );
        expect(changed.split('\n')).toHaveLength(2200);
      }
      const warm = samples.slice(1).sort((a, b) => a - b);
      const p95 = warm[Math.ceil(warm.length * 0.95) - 1];
      // The repository of the budget is the one that git makes today.
      if (format === 'sha1') {
        record('B25.checkpoint', p95 ?? Number.NaN, warm.length);
        record('B25.skipped', skipped, warm.length);
      }
      await annotate(JSON.stringify({ format, first: samples[0], p95, warm }));
      expect(p95).toBeLessThanOrEqual(2000);
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect((await readFile(index)).equals(before)).toBe(true);
      expect(await readdir(join(deps.runTempRoot, 'checkpoints'))).toEqual([]);
    },
  );
});
