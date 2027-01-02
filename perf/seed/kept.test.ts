import type * as Files from 'node:fs';
import { existsSync, fstatSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { copyKept, keptDir, removeFolder } from './kept';
import { SMALL } from './spec';

const synced = vi.hoisted(() => [] as number[]);
vi.mock('node:fs', async (original) => {
  const real = await original<typeof Files>();
  const fsyncSync = (fd: number) => {
    real.fsyncSync(fd);
    synced.push(fstatSync(fd).ino);
  };
  return { ...real, fsyncSync };
});

it('L27 §5.1: a copy is on the disk before anything is measured with it', () => {
  // A day long ago has no workspace of its own.
  const day = Date.UTC(1970, 0, 1 + (process.pid % 10_000));
  const source = keptDir(SMALL, day);
  onTestFinished(() => removeFolder(source));
  const files = ['koda.db', join('blobs', 'ab', 'one')];
  mkdirSync(join(source, 'blobs', 'ab'), { recursive: true });
  for (const name of files) writeFileSync(join(source, name), name);

  const { dir, cleanup } = copyKept(SMALL, day);
  // The first `fsync` of the app would write out the whole copy, and B23 would count it.
  expect(synced.sort()).toEqual(files.map((name) => statSync(join(dir, name)).ino).sort());
  cleanup();
  expect(existsSync(dir)).toBe(false);
});
