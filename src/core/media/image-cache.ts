import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import type { Clock } from '../kernel';

/** L03 §5.11: `image-proxy` results are cached in `cache/img` 24 h, keyed by the URL's hash. */
export const IMAGE_CACHE_MS = 24 * 60 * 60_000;
/** L02 §5.7: what all of them may take. */
export const IMAGE_CACHE_BYTES = 500 * 1024 * 1024;

const Meta = z.object({ contentType: z.string().min(1).max(64), at: z.number() });

export function imageKey(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

function metaOf(base: string) {
  try {
    return Meta.parse(JSON.parse(readFileSync(`${base}.json`, 'utf8')));
  } catch {
    return undefined;
  }
}

/**
 * Removes the pictures that are too old to be shown again, then the oldest ones until the rest
 * fits. Answers the bytes that stay.
 */
export function pruneImages(dir: string, now: number, most = IMAGE_CACHE_BYTES): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  const keys = new Set(names.map((name) => name.replace(/\.(?:json|tmp)$/, '')));
  const found = [...keys].map((key) => {
    const base = join(dir, key);
    return { base, size: sizeOf(base), at: metaOf(base)?.at ?? -Infinity };
  });
  let bytes = 0;
  for (const { base, size, at } of found.sort((a, b) => b.at - a.at)) {
    if (now - at < IMAGE_CACHE_MS && bytes + size <= most) bytes += size;
    else for (const end of ['', '.json', '.tmp']) rmSync(base + end, { force: true });
  }
  return bytes;
}

export function createImageCache(deps: { dir: string; clock: Clock; most?: number }) {
  const { dir, clock, most = IMAGE_CACHE_BYTES } = deps;
  /** Read from the disk once; each new picture adds to it. */
  let held: number | undefined;
  return {
    get(url: string): { contentType: string; data: Uint8Array } | null {
      const base = join(dir, imageKey(url));
      const meta = metaOf(base);
      if (!meta || clock.now() - meta.at >= IMAGE_CACHE_MS) return null;
      try {
        return { contentType: meta.contentType, data: readFileSync(base) };
      } catch {
        return null;
      }
    },
    put(url: string, contentType: string, data: Uint8Array): void {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const base = join(dir, imageKey(url));
      writeFileSync(`${base}.tmp`, data, { mode: 0o600 });
      renameSync(`${base}.tmp`, base);
      writeFileSync(`${base}.json`, JSON.stringify({ contentType, at: clock.now() }), {
        mode: 0o600,
      });
      held = held === undefined ? pruneImages(dir, clock.now(), most) : held + data.length;
      if (held > most) held = pruneImages(dir, clock.now(), most);
    },
  };
}
