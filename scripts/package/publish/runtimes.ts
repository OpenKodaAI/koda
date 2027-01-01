/** The archives of the managed runtimes in a release, and the lists of their vendors (L29 §5.10). */
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import type { ManagedRuntime } from '../../../src/contracts/build-manifest.ts';
import { HostTargetSchema } from '../../../src/contracts/host-builds.ts';
import { listed, signatureProblem } from './openpgp.ts';

/** Each system that Koda runs on, itself or as a host. */
export const PLATFORMS = (['darwin', 'linux', 'linux-musl', 'win32'] as const).flatMap((os) =>
  (['x64', 'arm64'] as const).map((arch) => HostTargetSchema.parse(`${os}-${arch}`)),
);

const fileOf = (url: string) => basename(new URL(url).pathname);

export const runtimeFile = ({ kind, version, os, arch, url }: ManagedRuntime) =>
  `runtime-${kind}-${version}-${os}-${arch}${/\.(?:tar\.\w+|\w+)$/.exec(fileOf(url))?.[0] ?? ''}`;

/** The list of hashes beside an archive, and the file that keeps it in a release. */
export function sumsOf({ kind, version, url }: Pick<ManagedRuntime, 'kind' | 'version' | 'url'>): {
  url: string;
  file: string;
  /** nodejs.org signs its list. unofficial-builds and `uv` do not. */
  signed: boolean;
} {
  if (kind === 'uv')
    return { url: url + '.sha256', file: `sums-${fileOf(url)}.txt`, signed: false };
  const signed = new URL(url).hostname === 'nodejs.org';
  return {
    url: new URL('SHASUMS256.txt', url).href,
    file: `sums-node-${version}${signed ? '' : '-unofficial'}.txt`,
    signed,
  };
}

export const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** `folder` holds the archives and lists of `fetch.ts`. `keys` holds the keys of Node. */
export function runtimeProblems(
  folder: string,
  runtimes: readonly ManagedRuntime[],
  keys: string,
): string[] {
  const problems: string[] = [];
  const read = (name: string) =>
    existsSync(join(folder, name)) ? readFileSync(join(folder, name)) : undefined;
  for (const kind of ['node', 'uv'] as const)
    for (const platform of PLATFORMS)
      if (!runtimes.some((one) => one.kind === kind && `${one.os}-${one.arch}` === platform))
        problems.push(`managedRuntimes has no ${kind} for ${platform}`);
  const checked = new Set<string>();
  for (const runtime of runtimes) {
    const name = runtimeFile(runtime);
    const archive = read(name);
    if (!archive) problems.push('missing: ' + name);
    else if (archive.length !== runtime.bytes || hashOf(archive) !== runtime.sha256)
      problems.push(`${name} is not the pinned file`);
    if (!runtime.mirrorUrl || fileOf(runtime.mirrorUrl) !== name)
      problems.push(`managedRuntimes does not name ${name} as its copy`);
    const sums = sumsOf(runtime);
    const list = read(sums.file);
    if (!list) {
      problems.push('missing: ' + sums.file);
      continue;
    }
    if (sums.signed && !checked.has(sums.file)) {
      checked.add(sums.file);
      const signature = read(sums.file + '.sig');
      const wrong = signature ? signatureProblem(list, signature, keys) : 'it has no signature';
      if (wrong !== undefined) problems.push(`${sums.file}: ${wrong}`);
    }
    if (listed(list.toString('utf8'), fileOf(runtime.url)) !== runtime.sha256)
      problems.push(`${sums.file} has another hash for ${fileOf(runtime.url)}`);
  }
  return problems;
}
