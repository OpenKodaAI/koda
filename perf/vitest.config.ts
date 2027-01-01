import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { mockConnectionDefine, testHooksDefine } from '../vite.shared';

const root = resolve(import.meta.dirname, '..');

/**
 * The part of `pnpm perf` without a window (L27 §5.4). One worker, one file after the other: two
 * measurements at once would measure each other.
 */
export default defineConfig({
  resolve: { alias: { '@koda/contracts': resolve(root, 'src/contracts') } },
  define: { ...testHooksDefine(true), ...mockConnectionDefine() },
  test: {
    name: 'perf',
    root,
    environment: 'node',
    globalSetup: [resolve(root, 'test/setup/reader.ts')],
    setupFiles: [
      resolve(root, 'test/setup/egress-guard.ts'),
      resolve(root, 'test/setup/git-config.ts'),
    ],
    include: [
      'perf/{core,seed,soak}/**/*.perf.ts',
      'perf/**/*.test.ts',
      // Two budgets that have a test of their own. `pnpm perf` turns on their long part.
      'src/core/api/compose/terminal-host.test.ts',
      'src/core/code/projects/workload.test.ts',
    ],
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
    silent: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
