import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runnerImport } from 'vite';
import { MEETING_DIR, SMALL_DIR } from './core';

const ROOT = resolve(import.meta.dirname, '../..');

/** The parts of `perf/seed` that are used here. */
interface Seed {
  SMALL: object;
  seedDir(spec: object): Promise<string>;
}

/**
 * Builds the workspace `W-small` of L27, or finds the one of today, before the workers start: they
 * would write the same folder at the same time. The seed opens a Core from its source, and Vite
 * reads that as the tests of the Core do. The loader of Playwright cannot.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const { module } = await runnerImport<Seed>(join(ROOT, 'perf/seed/index.ts'), {
    ...{ root: ROOT, configFile: false, logLevel: 'error' },
    define: { __KODA_TEST_HOOKS__: 'true' },
    resolve: { alias: { '@koda/contracts': join(ROOT, 'src/contracts') } },
  });
  process.env[SMALL_DIR] = await module.seedDir(module.SMALL);
  const meeting = await mkdtemp(join(tmpdir(), 'koda-flows-meeting-'));
  process.env[MEETING_DIR] = meeting;
  return () => rm(meeting, { recursive: true, force: true });
}
