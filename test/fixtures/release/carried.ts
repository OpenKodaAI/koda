/** What a release carries besides the app, small and with the real names: L29 §5.6, §5.10. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ManagedRuntime } from '../../../src/contracts/build-manifest';
import { tarGz, zip, type Entry } from '../../../scripts/host-bundle/archive';
import { needed } from '../../../scripts/host-bundle/check';
import { isWindows, type Target } from '../../../scripts/host-bundle/targets';
import { browserArchives } from '../../../scripts/package/publish/browsers';
import { PLATFORMS } from '../../../scripts/package/publish/runtimes';

const root = resolve(import.meta.dirname, '../../..');
/** `SHASUMS256.txt` of Node with the signature of a key that only the tests have. */
export const VENDOR_FILES = join(root, 'test/fixtures/publish');

/** Every job on Linux has it, and the release runs there. */
export const hasGpgv =
  process.platform === 'linux' || spawnSync('gpgv', ['--version']).status === 0;
export const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const pin = (data: Buffer) => ({ size: data.length, sha256: sha256(data) });
export const BASE = 'https://releases.koda.invalid/v1.0.0/';
export const NODE = '24.24.0';
/** Seconds. A zip knows no time before 1980. */
const TIME = 1_700_000_000;
export const SUMS = readFileSync(join(VENDOR_FILES, 'SHASUMS256.txt'));
const SIGNATURE = Buffer.from(
  readFileSync(join(VENDOR_FILES, 'SHASUMS256.txt.sig.base64'), 'utf8'),
  'base64',
);

/** `playwright-core` says it once: each answer starts five programs. */
export const browsers = browserArchives(root);

/** What the vendors would answer. A test that asks for anything else fails. */
export const vendor = (url: string): Promise<Buffer> => {
  const name = basename(new URL(url).pathname);
  const official = url.startsWith(`https://nodejs.org/dist/v${NODE}/`);
  if (name === 'SHASUMS256.txt.sig' && official) return Promise.resolve(SIGNATURE);
  if (name === 'SHASUMS256.txt' && official) return Promise.resolve(SUMS);
  if (name === 'SHASUMS256.txt')
    return Promise.resolve(
      Buffer.from(
        ['x64', 'arm64']
          .map((arch) => `node-v${NODE}-linux-${arch}-musl.tar.gz`)
          .map((file) => `${sha256('archive ' + file)}  ${file}\n`)
          .join(''),
      ),
    );
  if (name.endsWith('.sha256')) {
    const file = name.slice(0, -7);
    return Promise.resolve(Buffer.from(`${sha256('archive ' + file)} *${file}\n`));
  }
  return Promise.resolve(Buffer.from('archive ' + name));
};

export function runtimes(): ManagedRuntime[] {
  const one = (
    kind: 'node' | 'uv',
    platform: (typeof PLATFORMS)[number],
    version: string,
    url: string,
  ): ManagedRuntime => {
    const at = platform.lastIndexOf('-');
    const data = 'archive ' + basename(url);
    return {
      ...{ kind, version, url, bytes: data.length, sha256: sha256(data) },
      os: platform.slice(0, at) as ManagedRuntime['os'],
      arch: platform.slice(at + 1) as ManagedRuntime['arch'],
    };
  };
  return PLATFORMS.flatMap((platform) => {
    const musl = /^linux-musl-(.+)$/.exec(platform)?.[1];
    const file = platform.startsWith('win32-')
      ? platform.replace('win32', 'win') + '.zip'
      : (musl ? `linux-${musl}-musl` : platform) + '.tar.gz';
    const site = musl
      ? 'https://unofficial-builds.nodejs.org/download/release'
      : 'https://nodejs.org/dist';
    return [
      one('node', platform, NODE, `${site}/v${NODE}/node-v${NODE}-${file}`),
      one('uv', platform, '0.13.16', `https://github.com/uv/${platform}.tar.gz`),
    ];
  });
}

export function bundle(target: Target): Buffer {
  const entries: Entry[] = [...needed(target), 'LICENSE'].map((path) => ({
    ...{ path, data: Buffer.from('content of ' + path) },
    executable: path.startsWith('bin/'),
  }));
  return isWindows(target) ? zip(entries, TIME) : tarGz(entries, TIME, 1);
}
