/** Files of other projects that a bundle is made of, each with its size and hash in this folder. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fetchPinned } from '../zig.mjs';

export const root = resolve(import.meta.dirname, '../..');
export const out = join(root, 'out/host');

export interface Pin {
  url: string;
  size: number;
  sha256: string;
}

export const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** One of the JSON files of this folder. */
export const pinsIn = (file: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, file), 'utf8')) as Record<string, Pin>;

/** The pinned file, from `out/host/cache` or from its address. A kept file is checked again. */
export async function pinned(pin: Pin, cache = join(out, 'cache')): Promise<Buffer> {
  const kept = join(cache, basename(new URL(pin.url).pathname));
  if (existsSync(kept)) {
    const data = readFileSync(kept);
    if (data.length === pin.size && sha256(data) === pin.sha256) return data;
  }
  const data = await fetchPinned(pin);
  mkdirSync(cache, { recursive: true });
  writeFileSync(kept + '.part', data);
  renameSync(kept + '.part', kept);
  return data;
}
