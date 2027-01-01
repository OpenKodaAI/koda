/** Writes `build-manifest.json` (L29 §2) from what is on disk. Nothing in it is guessed. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import {
  HostTargetSchema,
  PinnedFileSchema,
  type CoreBundles,
} from '../../src/contracts/host-builds.ts';
import { CONTRACT_VERSION } from '../../src/contracts/version.ts';
import type { Target } from './binaries.ts';
import {
  BuildManifestSchema,
  type BuildManifest,
  type MissingPart,
} from '../../src/contracts/build-manifest.ts';
import { pinsOf, type Part } from './parts.ts';
import { trackOf, type Env } from './track.ts';

export interface ManifestInput {
  root: string;
  target: Target;
  version: string;
  parts: readonly Part[];
  missing: readonly MissingPart[];
  env: Env;
}

const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const git = (root: string, ...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

/** What `pnpm bundle:host` writes beside each bundle. */
const HostBundle = PinnedFileSchema.extend({ file: z.string().regex(/^[\w.+-]{1,200}$/) });

export function buildManifest(input: ManifestInput): BuildManifest {
  const { root, target, version, env } = input;
  const signingTrack = trackOf(target.platform, env);
  const browsers = join(root, 'resources/browser-builds.json');
  return BuildManifestSchema.parse({
    version,
    commit: git(root, 'rev-parse', 'HEAD'),
    buildDate: new Date(git(root, 'show', '-s', '--format=%cI', 'HEAD')).toISOString(),
    channel: version.includes('-') ? 'beta' : 'stable',
    ...target,
    signingTrack,
    updateMode: signingTrack === 'signed' ? 'install' : 'notify',
    contractVersion: CONTRACT_VERSION,
    schemaVersion: newestMigration(root),
    coreBundles: coreBundles(join(root, 'out/host'), env['KODA_RELEASE_BASE_URL']),
    hostHelpers: pinsOf(input.parts),
    managedRuntimes: json(join(root, 'resources/managed-runtimes.json')),
    ...(existsSync(browsers) ? { browserBuilds: json(browsers) } : {}),
    ...(env['KODA_RELEASE_PUBLIC_KEY'] ? { releasePublicKey: env['KODA_RELEASE_PUBLIC_KEY'] } : {}),
    ...(env['KODA_CRASH_DEFAULT_DSN'] ? { crashDefaultDsn: env['KODA_CRASH_DEFAULT_DSN'] } : {}),
    missingParts: input.missing,
  });
}

/** The id is the name of the file and is checked by the tests of `core/db`. */
export function newestMigration(root: string): string {
  const ids = readdirSync(join(root, 'src/core/db/migrations'))
    .flatMap((name) => /^(\d{14}_[a-z0-9_]+)\.ts$/.exec(name)?.[1] ?? [])
    .sort();
  const newest = ids.at(-1);
  if (newest === undefined) throw new Error('There are no migrations');
  return newest;
}

/** The bundles that this commit built. A desktop can fetch one only from the release that has it. */
export function coreBundles(folder: string, base: string | undefined): CoreBundles {
  if (!base || !existsSync(folder)) return {};
  const bundles: CoreBundles = {};
  for (const name of readdirSync(folder)) {
    const target = z
      .union([HostTargetSchema, z.literal('portable')])
      .safeParse(name.replace(/\.json$/, ''));
    if (!name.endsWith('.json') || !target.success) continue;
    const { file, size, sha256 } = HostBundle.parse(json(join(folder, name)));
    bundles[target.data] = { size, sha256, url: new URL(file, base.replace(/\/?$/, '/')).href };
  }
  return bundles;
}
