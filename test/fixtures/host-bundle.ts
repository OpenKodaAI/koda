import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { onTestFinished } from 'vitest';
import * as z from 'zod';
import { version } from '../../package.json';
import { readTarGz, tarGz } from '../../scripts/host-bundle/archive';
import { tempDir } from '../../src/core/kernel/testing';
import type { SshContainer } from '../ssh-container';
import { hostTarget } from '../ssh-container/target';

const root = resolve(import.meta.dirname, '../..');
type Target = typeof hostTarget | 'win32-x64';
const builtFor = (target: Target) => join(root, 'out/host', `${target}.json`);
const Pin = z.object({ file: z.string(), size: z.number(), sha256: z.string() });
const RELEASES = 'https://releases.koda.invalid';

/**
 * True where `pnpm bundle:host` made the Core for the Linux host of the container from this commit.
 * The CI jobs `host-bundle` and `ssh-musl` do, and set `KODA_REQUIRE_HOST_BUNDLE`, so that no test is left out there.
 */
export const hasHostBundle =
  process.platform === 'linux' &&
  (!!process.env.KODA_REQUIRE_HOST_BUNDLE || existsSync(builtFor(hostTarget)));

/**
 * The Core for a Windows host, which the CI job `ssh-windows` builds from its commit. Without that
 * job's variable it may be missing, and the tests say so.
 */
export const hasWindowsBundle =
  process.platform === 'win32' &&
  (!!process.env.KODA_REQUIRE_HOST_BUNDLE || existsSync(builtFor('win32-x64')));

/** One release of Koda: its version, the Core for a host and the resources of its app. */
export interface Release {
  version: string;
  archive: Buffer;
  resourcesDir: string;
}

/** The release that this commit would be. */
export function thisRelease(target: Target = hostTarget, url?: string): Release {
  const pin = Pin.parse(JSON.parse(readFileSync(builtFor(target), 'utf8')));
  return release(version, readFileSync(join(root, 'out/host', pin.file)), target, url);
}

/** Gives a release the helpers of a Windows host as well, as the app of the desktop has them. */
export function withWinsup(of: Release): Release {
  const folder = join(of.resourcesDir, 'host-helpers', 'win32-x64');
  mkdirSync(folder, { recursive: true });
  const bring = (name: string) => {
    const helper = readFileSync(join(root, 'out/helpers/win32-x64', name));
    writeFileSync(join(folder, name), helper);
    return pinOf(helper);
  };
  const file = join(of.resourcesDir, 'build-manifest.json');
  const hostHelpers = {
    'win32-x64': { kodaWinsup: bring('koda-winsup.exe'), kodaHook: bring('koda-hook.exe') },
  };
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as object;
  writeFileSync(file, JSON.stringify({ ...manifest, hostHelpers }));
  return of;
}

/** The same program under the name of an earlier release. */
export function earlierRelease(of: Release, name: string): Release {
  const entries = readTarGz(of.archive).map((entry) => {
    if (entry.path !== 'bin/koda-core') return entry;
    const script = entry.data.toString().replace('"$@"', `"$@" --app-version ${name}`);
    return { ...entry, data: Buffer.from(script) };
  });
  return release(name, tarGz(entries, 0, 1));
}

const pinOf = (data: Buffer) => ({
  size: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
});

function release(
  name: string,
  archive: Buffer,
  target: Target = hostTarget,
  url = `${RELEASES}/${name}.tar.gz`,
): Release {
  const { path, cleanup } = tempDir('koda-release-');
  onTestFinished(cleanup);
  for (const file of readdirSync(join(root, 'resources')))
    if (file !== 'build-manifest.json')
      cpSync(join(root, 'resources', file), join(path, file), { recursive: true });
  mkdirSync(join(path, 'host-helpers'));
  const pin = { url, ...pinOf(archive) };
  writeFileSync(
    join(path, 'build-manifest.json'),
    JSON.stringify({ coreBundles: { [target]: pin } }),
  );
  return { version: name, archive, resourcesDir: path };
}

/** The network of a container that has none: only its `curl` gets to what was put on the shelf. */
const CURL = `#!/bin/sh
while [ $# -gt 0 ]; do
  case $1 in -o) shift; out=$1 ;; https://*) name=\${1##*/} ;; esac
  shift
done
[ -f "/srv/shelf/$name" ] || exit 22
cp "/srv/shelf/$name" "$out"
`;

/** Puts a file of `root` into the container that every user can read. */
export async function place(
  container: SshContainer,
  path: string,
  content: string | Buffer,
  mode = '644',
): Promise<void> {
  const write = 'mkdir -p "$(dirname "$1")" && cat > "$1" && chmod "$2" "$1"';
  await container.run(['sh', '-c', write, 'put', path, mode], { input: content });
}

/** Lets the container download files by the last part of their address. */
export async function shelf(
  container: SshContainer,
  files: Readonly<Record<string, Buffer>>,
): Promise<void> {
  await place(container, '/usr/local/bin/curl', CURL, '755');
  for (const [name, content] of Object.entries(files))
    await place(container, `/srv/shelf/${name}`, content);
}

/** Puts releases where the container finds them. */
export const publish = (container: SshContainer, ...releases: Release[]): Promise<void> =>
  shelf(
    container,
    Object.fromEntries(releases.map(({ version: of, archive }) => [`${of}.tar.gz`, archive])),
  );

/** The Node that the bundle was made with, as its vendor packs it. */
export const nodeArchive = (name: string) => readFileSync(join(root, 'out/host/cache', name));
