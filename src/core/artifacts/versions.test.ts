import { it, expect } from 'vitest';
import { retained } from './versions';
it('L14 AC 32: keeps version one under the byte limit and releases old copies once 500 MB is exceeded', () => {
  const entries = Array.from({ length: 30 }, (_, i) => ({
    version: i + 1,
    blob_id: 'blb_' + i,
    size_bytes: 10_000_000,
  }));
  const keep = retained(entries);
  expect(keep.size).toBe(20);
  expect(keep.has(1)).toBe(true);
  expect(keep.has(11)).toBe(false);
  const larger = retained(entries.map((e) => ({ ...e, size_bytes: 50_000_000 })));
  expect([...larger].sort((a, b) => a - b)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
});
