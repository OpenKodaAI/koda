import type { BuildManifest } from '@koda/contracts/build-manifest';

/** The names of L29 §5.1 and §5.5, all built here. No name and no address comes from a feed. */

export type Platform = BuildManifest['platform'];
export type Arch = BuildManifest['arch'];
export type Channel = BuildManifest['channel'];
export interface System {
  platform: Platform;
  arch: Arch;
}

/** The lasting pre-release that holds the feeds of the beta channel and nothing else (R5453). */
const BETA_FEED = 'beta-feed';

export function feedName({ platform, arch }: System): string {
  if (platform === 'darwin') return 'latest-mac.yml';
  if (platform === 'win32') return 'latest.yml';
  return arch === 'arm64' ? 'latest-linux-arm64.yml' : 'latest-linux.yml';
}

/** Only the address of a repository on GitHub: `git+https://github.com/owner/name.git`. */
export function repositoryPage(address: string): string {
  const [, owner, name] =
    /^(?:git\+)?https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(address) ?? [];
  if (!owner || !name) throw new Error('package.json has no repository on GitHub');
  return `https://github.com/${owner}/${name}`;
}

export const feedUrl = (page: string, channel: Channel, system: System): string =>
  channel === 'beta'
    ? `${page}/releases/download/${BETA_FEED}/${feedName(system)}`
    : `${page}/releases/latest/download/${feedName(system)}`;
export const releasePage = (page: string, version: string): string =>
  `${page}/releases/tag/v${version}`;
export const fileUrl = (page: string, version: string, name: string): string =>
  `${page}/releases/download/v${version}/${name}`;

/**
 * The files that a feed may name for this system, the best one first. A build of a machine that
 * nobody could start it on says `-preview` (L29 §5.7). `-unsigned` is for a person to download.
 */
export function fileNames(
  { platform, arch }: System,
  version: string,
  mode: 'install' | 'notify',
): string[] {
  const linux = arch === 'x64' ? 'x86_64' : 'arm64';
  const [stem, ending] = {
    darwin: [`Koda-${version}-mac-${arch}`, 'zip'],
    win32: [`Koda-Setup-${version}-${arch}`, 'exe'],
    linux: [`Koda-${version}-${linux}`, 'AppImage'],
  }[platform] as [string, string];
  const marks = ['', '-preview'];
  if (mode === 'notify') marks.push('-unsigned', '-unsigned-preview');
  return marks.map((mark) => `${stem}${mark}.${ending}`);
}
