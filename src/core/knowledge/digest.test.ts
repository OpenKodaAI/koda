import { expect, it, vi } from 'vitest';
import type * as Crypto from 'node:crypto';
import { digest, digestFile, HASH_HERE } from './digest';

const hashedHere = vi.hoisted(() => [] as number[]);
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof Crypto>();
  return {
    ...crypto,
    createHash: (name: string) => {
      const hash = crypto.createHash(name);
      const update = hash.update.bind(hash);
      hash.update = (value: string | NodeJS.ArrayBufferView) => {
        hashedHere.push(typeof value === 'string' ? value.length : value.byteLength);
        return update(value as string);
      };
      return hash;
    },
  };
});

it('L27 B14: hashes a big file in another thread, with the same result', async () => {
  const big = new Uint8Array(HASH_HERE + 1).fill(7);
  const found = await digestFile(big);
  expect(hashedHere).toEqual([]);
  expect(found).toBe(digest(big));
  expect(await digestFile(big.subarray(0, 10))).toBe(digest(big.subarray(0, 10)));
});
