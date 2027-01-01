import { join } from 'node:path';
import { testKernel } from '../kernel/testing';
import { createImageCache } from './image-cache';

/** Seed the real cache for offline Electron tests. Access still goes through the Core's grants. */
export function seedCachedPng(dataDir: string, url: string, bytes: Uint8Array, at: number): void {
  const { clock } = testKernel(at);
  const cache = createImageCache({ dir: join(dataDir, 'cache', 'img'), clock });
  cache.put(url, 'image/png', bytes);
}
