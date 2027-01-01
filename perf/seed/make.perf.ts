import { expect, it } from 'vitest';
import { LARGE, seedDir, SMALL } from './index';

/** `pnpm perf:seed`: builds the two workspaces, or finds the ones of today. */
it.each([SMALL, LARGE])('has the seeded workspace $name', async (spec) => {
  const started = performance.now();
  const dir = await seedDir(spec);
  console.warn(
    `[seed] ${spec.name}: ${((performance.now() - started) / 1_000).toFixed(1)} s, ${dir}`,
  );
  expect(dir).toContain(spec.name);
});
