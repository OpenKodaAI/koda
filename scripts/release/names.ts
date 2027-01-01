/** The files of a version (L29 §5.1), made from the names that the updater of the app expects. */
import * as z from 'zod';
import { AppVersionSchema } from '../../src/contracts/entities/release.ts';
import type { Channel, System } from '../../src/main/updates/names.ts';

/** One package each, on its own runner (R5263). */
export const PACKAGES = [
  'darwin-arm64',
  'darwin-x64',
  'win32-x64',
  'win32-arm64',
  'linux-x64',
  'linux-arm64',
] as const;
export const PackageTargetSchema = z.enum(PACKAGES);
export type PackageTarget = z.infer<typeof PackageTargetSchema>;

export const systemOf = (target: PackageTarget): System => {
  const [platform, arch] = target.split('-') as [System['platform'], System['arch']];
  return { platform, arch };
};
export const channelOf = (version: string): Channel => (version.includes('-') ? 'beta' : 'stable');

/** `v1.2.3` and `v1.2.3-beta.4`. No other tag is a release. */
export function versionOf(tag: string): string {
  const version = /^v(\d+\.\d+\.\d+(?:-beta\.\d+)?)$/.exec(tag)?.[1];
  if (version === undefined) throw new Error(`${tag} is no tag of a release, like v1.2.3`);
  return AppVersionSchema.parse(version);
}

/** What the packing of one system leaves, without the feed. */
export function installers(target: PackageTarget, version: string, unsigned: boolean): string[] {
  const { platform, arch } = systemOf(target);
  const mark = unsigned && platform !== 'linux' ? '-unsigned' : '';
  if (platform === 'darwin')
    return ['dmg', 'zip'].map((ending) => `Koda-${version}-mac-${arch}${mark}.${ending}`);
  if (platform === 'win32') return [`Koda-Setup-${version}-${arch}${mark}.exe`];
  const [image, deb] = arch === 'x64' ? ['x86_64', 'amd64'] : ['arm64', 'arm64'];
  return [`Koda-${version}-${image}.AppImage`, `Koda-${version}-${deb}.deb`];
}

const ENDING = /\.(dmg|zip|exe|AppImage|deb)(\.blockmap)?$/;
/** L29 §5.7: what was only started under emulation says so. */
export const preview = (name: string): string => name.replace(ENDING, '-preview.$1$2');

export const isFeed = (name: string): boolean => /^latest[a-z0-9-]*\.yml$/.test(name);
/** What `SHA256SUMS` leaves out: a rollout changes the feeds, and lists do not list themselves. */
export const isListed = (name: string): boolean =>
  !isFeed(name) && !name.endsWith('.minisig') && !name.startsWith('SHA256SUMS');
