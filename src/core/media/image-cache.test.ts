import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { FakeClock } from '../kernel';
import { tempDir } from '../kernel/testing';
import { IMAGE_CACHE_MS, createImageCache } from './image-cache';

function setUp(most: number) {
  const { path, cleanup } = tempDir('koda-pictures-');
  onTestFinished(cleanup);
  const clock = new FakeClock();
  const cache = () => createImageCache({ dir: path, clock, most });
  return { path, clock, cache, files: () => readdirSync(path).length };
}
const picture = (bytes: number) => new Uint8Array(bytes);

it('L02 §5.7: the oldest pictures make room for a new one', () => {
  const { clock, cache } = setUp(100);
  const pictures = cache();
  for (const name of ['a', 'b', 'c']) {
    pictures.put(name, 'image/png', picture(40));
    clock.advance(1_000);
  }
  expect(['a', 'b', 'c'].map((name) => pictures.get(name)?.data.length)).toEqual([
    undefined,
    40,
    40,
  ]);
});

it('L02 §5.7: pictures that are too old to be shown leave the disk with the first new one', () => {
  const { path, clock, cache, files } = setUp(1_000);
  cache().put('old', 'image/png', picture(10));
  writeFileSync(join(path, 'half.tmp'), 'x');
  clock.advance(IMAGE_CACHE_MS);
  const next = cache();
  next.put('new', 'image/png', picture(10));
  expect(files()).toBe(2);
  expect(next.get('new')?.contentType).toBe('image/png');
});
