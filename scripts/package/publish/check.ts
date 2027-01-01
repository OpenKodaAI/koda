/**
 * Whether a release is whole: every bundle, helper, runtime and browser that the build manifest of
 * its app names is attached with the same hash (L29 AC 13, 17, 25). It reads files and downloads
 * nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BuildManifest } from '../../../src/contracts/build-manifest.ts';
import type { PinnedFile } from '../../../src/contracts/host-builds.ts';
import { verifyMinisign } from '../../../src/core/kernel/minisign.ts';
import { problems as bundleProblems, read as readBundle } from '../../host-bundle/check.ts';
import { TARGETS } from '../../host-bundle/targets.ts';
import type { BrowserPlatform } from './browsers.ts';
import { listed } from './openpgp.ts';
import { hashOf, PLATFORMS, runtimeProblems } from './runtimes.ts';

export interface ReleaseInput {
  /** The files that are attached to the release. */
  folder: string;
  manifest: BuildManifest;
  /** The key in the app. A release without a key has nothing that a host could trust. */
  publicKey: string | undefined;
  /** The revision of `playwright-core`. */
  revision: string;
  /** `resources/keys/nodejs`. */
  keys: string;
  /** The folder of the build, which no file may name. */
  machine: string;
}

export function releaseProblems(input: ReleaseInput): string[] {
  const { folder, manifest, keys } = input;
  return [
    ...bundlesOf(input),
    ...PLATFORMS.filter((platform) => !platform.startsWith('linux-musl-'))
      .filter((platform) => manifest.hostHelpers[platform] === undefined)
      .map((platform) => 'hostHelpers has nothing for ' + platform),
    ...runtimeProblems(folder, manifest.managedRuntimes, keys),
    ...browsersOf(input),
  ];
}

const nameOf = (url: string) => basename(new URL(url).pathname);

function attached(folder: string, url: string, pin: PinnedFile): Buffer | string {
  const name = nameOf(url);
  if (!existsSync(join(folder, name))) return 'missing: ' + name;
  const data = readFileSync(join(folder, name));
  return data.length === pin.size && hashOf(data) === pin.sha256
    ? data
    : `${name} is not the file of the build manifest`;
}

function bundlesOf({ folder, manifest, publicKey, machine }: ReleaseInput): string[] {
  const text = (name: string) =>
    existsSync(join(folder, name)) ? readFileSync(join(folder, name)) : Buffer.alloc(0);
  const sums = text('SHA256SUMS-core');
  const signature = text('SHA256SUMS-core.minisig').toString('utf8');
  const found = verifyMinisign(sums, signature, publicKey ?? '')
    ? []
    : ['The key of the app did not sign SHA256SUMS-core'];
  for (const target of TARGETS) {
    const pin = manifest.coreBundles[target];
    if (!pin) {
      found.push('coreBundles has nothing for ' + target);
      continue;
    }
    const name = nameOf(pin.url);
    if (listed(sums.toString('utf8'), name) !== pin.sha256)
      found.push('SHA256SUMS-core has another hash for ' + name);
    const archive = attached(folder, pin.url, pin);
    if (typeof archive === 'string') found.push(archive);
    else
      found.push(
        ...bundleProblems(readBundle(archive, target), target, machine).map(
          (problem) => `${name}: ${problem}`,
        ),
      );
  }
  return found;
}

function browsersOf({ folder, manifest, revision }: ReleaseInput): string[] {
  const builds = manifest.browserBuilds ?? {};
  return PLATFORMS.flatMap((platform) => {
    // A host with musl runs no build of Playwright and has no key in the manifest.
    if (platform.startsWith('linux-musl-')) return [];
    const build = builds[platform as BrowserPlatform];
    if (!build) return ['browserBuilds has nothing for ' + platform];
    if (build.revision !== revision)
      return [`browserBuilds has revision ${build.revision} for ${platform}, not ${revision}`];
    const archive = attached(folder, build.mirrorUrl, build);
    return typeof archive === 'string' ? [archive] : [];
  });
}
