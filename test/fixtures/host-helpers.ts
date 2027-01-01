import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { onTestFinished } from 'vitest';
import * as z from 'zod';
import { tempDir } from '../../src/core/kernel/testing';

const root = resolve(import.meta.dirname, '../..');
/** What is in the manifest of the app: the name of a file follows from its helper. */
const Built = z.record(z.string(), z.object({ size: z.number(), sha256: z.string() }));

/**
 * True where the helpers of a Linux host were built and run on this machine. The CI job `helpers`
 * builds them and sets `KODA_REQUIRE_HELPERS`, so a build that is missing there fails its tests.
 */
export const hasHostHelpers =
  process.platform === 'linux' &&
  process.arch === 'x64' &&
  (!!process.env.KODA_REQUIRE_HELPERS ||
    existsSync(join(root, 'out/helpers/linux-x64/manifest.json')));

/** The resources of an app with the programs that `pnpm helpers` built for the hosts of `target`. */
export function resourcesWithHelpers(target: string): string {
  const built = join(root, 'out/helpers', target);
  const manifest = join(built, 'manifest.json');
  if (!existsSync(manifest)) throw new Error(`${manifest} is missing. Run \`pnpm helpers\` first.`);
  const pins = Built.parse(JSON.parse(readFileSync(manifest, 'utf8')));
  const { path, cleanup } = tempDir('koda-resources-');
  onTestFinished(cleanup);
  for (const name of readdirSync(join(root, 'resources')))
    symlinkSync(join(root, 'resources', name), join(path, name));
  mkdirSync(join(path, 'host-helpers'));
  symlinkSync(built, join(path, 'host-helpers', target));
  const hostHelpers = {
    [target]: {
      kodaHook: pins['koda-hook'],
      kodaNetbridge: pins['koda-netbridge'],
      kodaWinsup: pins['koda-winsup'],
    },
  };
  writeFileSync(join(path, 'build-manifest.json'), JSON.stringify({ hostHelpers }));
  return path;
}
