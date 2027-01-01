/** The steps of `index.ts`. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import {
  BuildManifestSchema,
  ManagedRuntimeSchema,
} from '../../../src/contracts/build-manifest.ts';
import { TARGETS } from '../../host-bundle/targets.ts';
import { browserArchives } from './browsers.ts';
import { releaseProblems } from './check.ts';
import { fetchBrowsers, fetchRuntimes, overHttps, type Get } from './fetch.ts';
import { nodePinProblems } from './node-pins.ts';

const root = resolve(import.meta.dirname, '../../..');
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

function report(problems: readonly string[]) {
  if (problems.length > 0) throw new Error('This cannot be released:\n' + problems.join('\n'));
  process.stdout.write('everything is there\n');
}

/** What a test puts in the place of the real thing. */
export interface Outside {
  /** Where `resources/` and `scripts/` are. */
  root: string;
  /** The keys of the people who release Node. */
  keys: string;
  get: Get;
  env: Readonly<Record<string, string | undefined>>;
}
const REAL: Outside = {
  ...{ root, keys: join(root, 'resources/keys/nodejs'), get: overHttps, env: process.env },
};

/** `index.ts` calls it with the words of its command line. A folder is relative to the repository. */
export async function main(
  [step, words = '']: readonly string[],
  { root: here, keys, get, env } = REAL,
): Promise<void> {
  const folder = words && resolve(here, words);
  if (step === 'fetch' && folder) {
    const base = env['KODA_RELEASE_BASE_URL'];
    if (!base) throw new Error('KODA_RELEASE_BASE_URL is not set');
    const write = (name: string, value: unknown) =>
      writeFileSync(join(here, 'resources', name), JSON.stringify(value, null, 2) + '\n');
    const pins = z.array(ManagedRuntimeSchema);
    const runtimes = pins.parse(json(join(here, 'resources/managed-runtimes.json')));
    write('managed-runtimes.json', await fetchRuntimes(folder, runtimes, base, get));
    write('browser-builds.json', await fetchBrowsers(folder, browserArchives(root), base, get));
  } else if (step === 'check' && folder) {
    // One for each package. They agree about everything that is checked here (`release/gather.ts`).
    const [name] = readdirSync(folder).filter((one) => /^build-manifest[\w-]*\.json$/.test(one));
    if (!name) throw new Error(`There is no build manifest in ${folder}`);
    const manifest = BuildManifestSchema.parse(json(join(folder, name)));
    const [chromium] = browserArchives(root);
    report(
      releaseProblems({
        folder,
        manifest,
        publicKey: manifest.releasePublicKey,
        revision: chromium?.revision ?? '',
        keys,
        machine: here,
      }),
    );
  } else if (step === 'node-pins') {
    const targets = TARGETS.filter((target) => target !== 'portable');
    report(
      await nodePinProblems(json(join(here, 'scripts/host-bundle/node.json')), targets, keys, get),
    );
  } else {
    throw new Error('Say `fetch <folder>`, `check <folder>` or `node-pins`');
  }
}
