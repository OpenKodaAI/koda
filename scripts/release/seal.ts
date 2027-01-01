/** Signs a release, and reads it as an installed Koda will (L29 §5.4, §5.5). */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BuildManifestSchema, type BuildManifest } from '../../src/contracts/build-manifest.ts';
import { readFeed } from '../../src/main/updates/feed.ts';
import { feedName, type Channel } from '../../src/main/updates/names.ts';
import { readSummary } from './gather.ts';
import { channelOf, isFeed, systemOf } from './names.ts';
import { signed, type Signer } from './sign.ts';

export const feedComment = (channel: Channel, version: string, seq: number): string =>
  `koda-feed ${channel} ${version} ${seq}`;
export const secondsOf = (now: number): number => Math.floor(now / 1_000);

/** A signature holds for one version, one processor and one name, so nobody can use it for another. */
function commentFor(name: string, version: string, now: number): string | undefined {
  if (isFeed(name)) return feedComment(channelOf(version), version, secondsOf(now));
  if (name === 'SHA256SUMS' || name === 'SHA256SUMS-core') return `koda ${version} all ${name}`;
  if (!name.endsWith('.AppImage')) return undefined;
  return `koda ${version} ${name.includes('x86_64') ? 'x64' : 'arm64'} ${name}`;
}

export function seal(
  folder: string,
  { sign, publicKey, now }: { sign: Signer; publicKey: string; now: number },
): string[] {
  const { version } = readSummary(folder);
  return readdirSync(folder)
    .sort()
    .flatMap((name) => {
      const comment = commentFor(name, version, now);
      if (comment === undefined) return [];
      const file = join(folder, name);
      writeFileSync(`${file}.minisig`, signed(sign, publicKey, file, comment));
      return [name];
    });
}

export const manifestsIn = (folder: string): BuildManifest[] =>
  readdirSync(folder)
    .filter((name) => /^build-manifest-[\w-]+\.json$/.test(name))
    .map((name) => BuildManifestSchema.parse(JSON.parse(readFileSync(join(folder, name), 'utf8'))));

/** Every package of the release asks for an update of itself, with the reader of the app. */
export function feedProblems(folder: string): string[] {
  const { version, packages } = readSummary(folder);
  const manifests = manifestsIn(folder);
  return packages
    .filter(({ shipped }) => shipped)
    .flatMap(({ target }) => {
      const system = systemOf(target);
      const manifest = manifests.find(
        ({ platform, arch }) => platform === system.platform && arch === system.arch,
      );
      if (!manifest) return [`There is no build manifest for ${target}`];
      const { updateMode, releasePublicKey } = manifest;
      if (updateMode === 'off' || !releasePublicKey) return [`${target} looks for no update`];
      const file = join(folder, feedName(system));
      const read = readFeed({
        bytes: readFileSync(file),
        signature: readFileSync(`${file}.minisig`, 'utf8'),
        ...{ publicKey: releasePublicKey, channel: channelOf(version), system },
        ...{ mode: updateMode, highest: 0 },
      });
      if ('refused' in read) return [`An installed Koda on ${target} refuses it: ${read.refused}`];
      return existsSync(join(folder, read.file.url)) ? [] : [`${read.file.url} is not attached`];
    });
}
