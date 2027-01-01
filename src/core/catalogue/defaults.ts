import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KodaError } from '../kernel';
import type { CatalogueFetch, ModelDirectory, Resources } from './ports';

/**
 * Named defaults for compose (M2 breakdown §2.5 step 2) until the owning packages land, and the
 * `Resources` reader of the bundled files.
 */

/** No provider rows yet (package B): `providers.catalogue` lists nothing, `profile` finds nothing. */
export const noModelDirectory: ModelDirectory = {
  brandConnection: () => null,
  hasCatalogueKey: () => false,
  model: () => undefined,
};

/** No provider-net yet (package D): a refresh fails like an unreachable host and is retried. */
export const noCatalogueFetch: CatalogueFetch = {
  fetchCatalogue: () =>
    Promise.reject(new KodaError('provider.unreachable', { detail: 'catalogue fetch not wired' })),
};

const MARKER = 'catalogue.json.gz';
const MAX_DEPTH = 6;

/**
 * The folders that may hold `resources/`, in order: the packaged app's `process.resourcesPath`
 * (electron-builder `extraResources`, L29), then the nearest `resources/` above `from` (the source
 * tree in development, tests and `out/` builds).
 */
export function resourceDirs(from: string): string[] {
  const dirs: string[] = [];
  const packaged = (process as { resourcesPath?: unknown }).resourcesPath;
  if (typeof packaged === 'string') dirs.push(join(packaged, 'resources'));
  let dir = from.startsWith('file:') ? dirname(fileURLToPath(from)) : from;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    dirs.push(join(dir, 'resources'));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs;
}

/** Reads from the first of `dirs` that holds the bundled catalogue. */
export function createResources(dirs: readonly string[]): Resources {
  const root = dirs.find((dir) => existsSync(join(dir, MARKER)));
  return {
    read(name) {
      if (root === undefined) return undefined;
      const path = join(root, name);
      return existsSync(path) ? readFileSync(path) : undefined;
    },
  };
}
