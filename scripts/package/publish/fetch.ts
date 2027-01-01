/** Puts the files of other projects that a release carries into its folder (L29 §5.7, step 2). */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserBuilds } from '../../../src/contracts/browser-builds.ts';
import type { ManagedRuntime } from '../../../src/contracts/build-manifest.ts';
import { browserFile, type BrowserArchive } from './browsers.ts';
import { hashOf, runtimeFile, sumsOf } from './runtimes.ts';

export type Get = (url: string) => Promise<Buffer>;

export const overHttps: Get = async (url) => {
  const answer = await fetch(url);
  if (!answer.ok || !answer.url.startsWith('https:'))
    throw new Error(`${url} answered ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
};

/** A file that is there is not fetched again. The check after it judges every file by its hash. */
async function keep(folder: string, name: string, url: string, get: Get): Promise<Buffer> {
  const path = join(folder, name);
  if (existsSync(path)) return readFileSync(path);
  const data = await get(url);
  writeFileSync(path + '.part', data);
  renameSync(path + '.part', path);
  return data;
}

/** The address of a file of the release at `base`. */
const addressOf = (name: string, base: string) => new URL(name, base.replace(/\/?$/, '/')).href;

/** The pins again, each with the address of the copy that this release carries. */
export async function fetchRuntimes(
  folder: string,
  runtimes: readonly ManagedRuntime[],
  base: string,
  get: Get = overHttps,
): Promise<ManagedRuntime[]> {
  mkdirSync(folder, { recursive: true });
  const mirrored: ManagedRuntime[] = [];
  for (const runtime of runtimes) {
    const sums = sumsOf(runtime);
    await keep(folder, sums.file, sums.url, get);
    if (sums.signed) await keep(folder, sums.file + '.sig', sums.url + '.sig', get);
    const name = runtimeFile(runtime);
    await keep(folder, name, runtime.url, get);
    mirrored.push({ ...runtime, mirrorUrl: addressOf(name, base) });
  }
  return mirrored;
}

/**
 * `browserBuilds` of the build manifest. Playwright publishes no hashes, so the pin is the hash of
 * what came over HTTPS now, and the release carries that very file. `base` is its address.
 */
export async function fetchBrowsers(
  folder: string,
  archives: readonly BrowserArchive[],
  base: string,
  get: Get = overHttps,
): Promise<BrowserBuilds> {
  mkdirSync(folder, { recursive: true });
  const builds: BrowserBuilds = {};
  for (const archive of archives) {
    const { platforms, revision, url } = archive;
    const name = browserFile(archive);
    const data = await keep(folder, name, url, get);
    const mirrorUrl = addressOf(name, base);
    for (const platform of platforms)
      builds[platform] = { revision, url, mirrorUrl, size: data.length, sha256: hashOf(data) };
  }
  return builds;
}
