/** Puts the release together from the work of the packing jobs (L29 §5.7 steps 3 to 5). */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import { AppVersionSchema } from '../../src/contracts/entities/release.ts';
import { feedName } from '../../src/main/updates/names.ts';
import { merge, readParts } from './feeds.ts';
import {
  isFeed,
  isListed,
  PackageTargetSchema,
  PACKAGES,
  preview,
  systemOf,
  type PackageTarget,
} from './names.ts';
import { readShip, type Ship } from './ship.ts';

/** Kept beside the folder: what the page of the release tells about each system. */
const SummarySchema = z.strictObject({
  version: AppVersionSchema,
  packages: z.array(
    z.strictObject({
      target: PackageTargetSchema,
      shipped: z.boolean(),
      preview: z.boolean(),
      signed: z.boolean(),
    }),
  ),
});
export type Summary = z.infer<typeof SummarySchema>;
const summaryOf = (folder: string) => `${folder}.json`;
export const readSummary = (folder: string): Summary =>
  SummarySchema.parse(JSON.parse(readFileSync(summaryOf(folder), 'utf8')));

/** What the packages of one release cannot disagree about. */
const SHARED = [
  ...(['version', 'commit', 'coreBundles', 'hostHelpers', 'managedRuntimes'] as const),
  ...(['browserBuilds', 'releasePublicKey'] as const),
];

/** The name of what a packing job uploads, and so of its folder after the download. */
const shipIn = (from: string, target: PackageTarget) => join(from, `package-${target}`);

export function gather(from: string, folder: string, version: string): Summary {
  const absent = PACKAGES.filter(
    (target) => !existsSync(join(shipIn(from, target), 'verdict.json')),
  );
  // A smoke run that failed is an answer. A job that said nothing is not.
  if (absent.length > 0) throw new Error(`Nothing came from ${absent.join(', ')}`);
  const ships = PACKAGES.map((target) => readShip(shipIn(from, target)));
  const [first] = ships;
  for (const { target, manifest } of ships) {
    const other = SHARED.filter((key) => !isDeepStrictEqual(manifest[key], first?.manifest[key]));
    if (other.length > 0) throw new Error(`${target} was built with another ${other.join(', ')}`);
    if (manifest.version !== version) throw new Error(`${target} has version ${manifest.version}`);
  }
  const shipped = ships.filter(({ passed }) => passed);
  if (shipped.length === 0) throw new Error('No package started, so there is nothing to release');
  mkdirSync(folder, { recursive: true });
  for (const ship of shipped) copyShip(ship, folder);
  writeFeeds(shipped, folder);
  const summary: Summary = {
    version,
    packages: ships.map(({ target, passed, emulated, manifest }) => ({
      ...{ target, shipped: passed, preview: emulated },
      signed: manifest.signingTrack === 'signed',
    })),
  };
  writeFileSync(summaryOf(folder), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

function copyShip({ folder: own, files, emulated, target }: Ship, folder: string) {
  for (const name of files.filter((one) => !isFeed(one)))
    copyFileSync(join(own, name), join(folder, emulated ? preview(name) : name));
  copyFileSync(join(own, 'build-manifest.json'), join(folder, `build-manifest-${target}.json`));
}

function writeFeeds(ships: readonly Ship[], folder: string) {
  const nameOf = ({ target }: Ship) => feedName(systemOf(target));
  for (const name of new Set(ships.map(nameOf))) {
    const group = ships.filter((ship) => nameOf(ship) === name);
    const parts = group.map(({ target, folder: own, emulated }) => {
      const feed = readParts(readFileSync(join(own, name), 'utf8'));
      const files = feed.files.map((file) =>
        emulated ? { ...file, url: preview(file.url) } : file,
      );
      return { target, feed: { ...feed, files } };
    });
    writeFileSync(join(folder, name), merge(folder, parts));
  }
}

/** `SHA256SUMS` for a person, and `SHA256SUMS-core` for the desktop that installs on a host. */
export function sums(folder: string): void {
  const lines = readdirSync(folder)
    .filter(isListed)
    .sort()
    .map((name) => {
      const hash = createHash('sha256')
        .update(readFileSync(join(folder, name)))
        .digest('hex');
      return { name, line: `${hash}  ${name}\n` };
    });
  const write = (file: string, list: typeof lines) =>
    writeFileSync(join(folder, file), list.map(({ line }) => line).join(''));
  write('SHA256SUMS', lines);
  write(
    'SHA256SUMS-core',
    lines.filter(({ name }) => name.startsWith('koda-core-')),
  );
}
