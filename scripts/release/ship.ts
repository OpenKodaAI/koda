/** What one packing job hands over: its installers, its feed, its manifest and what the smoke run said. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import { BuildManifestSchema, type BuildManifest } from '../../src/contracts/build-manifest.ts';
import { feedName } from '../../src/main/updates/names.ts';
import { folderOf, packedApp } from '../package/layout.ts';
import { installers, PackageTargetSchema, systemOf, type PackageTarget } from './names.ts';

const VerdictSchema = z.strictObject({
  target: PackageTargetSchema,
  passed: z.boolean(),
  /** Started under another processor or system than the one it is for (L29 §5.7). */
  emulated: z.boolean(),
});
export type Verdict = z.infer<typeof VerdictSchema>;
export interface Ship extends Verdict {
  folder: string;
  manifest: BuildManifest;
  /** Names in `folder`. */
  files: string[];
}

/** `outcome` is the word of GitHub for the step of the smoke run. */
export function pack(root: string, target: PackageTarget, outcome: string, emulated: boolean) {
  const release = join(root, 'release');
  const { platform, arch } = systemOf(target);
  const app = packedApp(join(release, folderOf(platform, arch)), platform);
  const manifest = BuildManifestSchema.parse(
    JSON.parse(readFileSync(join(app.resources, 'resources/build-manifest.json'), 'utf8')),
  );
  if (manifest.platform !== platform || manifest.arch !== arch)
    throw new Error(`release/ has a package for ${manifest.platform}-${manifest.arch}`);
  const main = installers(target, manifest.version, manifest.signingTrack === 'unsigned');
  const files = [
    ...main,
    ...main.map((name) => `${name}.blockmap`).filter((name) => existsSync(join(release, name))),
    feedName({ platform, arch }),
  ];
  const absent = files.filter((name) => !existsSync(join(release, name)));
  if (absent.length > 0) throw new Error(`The package of ${target} has no ${absent.join(', ')}`);
  const folder = join(root, 'out/ship', target);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const name of files) copyFileSync(join(release, name), join(folder, name));
  const verdict: Verdict = { target, passed: outcome === 'success', emulated };
  writeFileSync(join(folder, 'verdict.json'), JSON.stringify(verdict));
  writeFileSync(join(folder, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

export function readShip(folder: string): Ship {
  const json = (name: string): unknown => JSON.parse(readFileSync(join(folder, name), 'utf8'));
  const files = readdirSync(folder).filter(
    (name) => name !== 'verdict.json' && name !== 'build-manifest.json',
  );
  return {
    ...VerdictSchema.parse(json('verdict.json')),
    ...{ folder, files: files.sort() },
    manifest: BuildManifestSchema.parse(json('build-manifest.json')),
  };
}
