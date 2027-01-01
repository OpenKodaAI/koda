import { createHash } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { tempDir } from '../kernel/testing';
import { assetPath, installAssets, readAsset } from './assets';
import { MODEL_BYTES, MODEL_FILES } from './models';

it('L11 AC 21: bad digests never publish even a partial model directory', async ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const download = vi.fn(async (_url: string, n: number) => new Uint8Array(n));
  await expect(
    installAssets(dir.path, 'e5', download, new AbortController().signal, vi.fn()),
  ).rejects.toMatchObject({ code: 'embedding.integrity' });
  expect(await readdir(dir.path)).toEqual([]);
  expect(download).toHaveBeenCalledExactlyOnceWith(
    MODEL_FILES.e5[0].url,
    MODEL_FILES.e5[0].bytes,
    expect.any(AbortSignal),
  );
  expect(assetPath(dir.path, 'e5')).not.toBe(assetPath(dir.path, 'ocr'));
  expect(MODEL_BYTES.ocr).toBe(6095844);
});

it('rejects equal-size corruption, oversize and cancellation without a network fallback', async ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const file = {
    ...MODEL_FILES.ocr[0],
    bytes: 3,
    sha256: createHash('sha256').update('abc').digest('hex'),
  };
  const path = join(dir.path, file.name);
  await writeFile(path, 'abc');
  expect((await readAsset(dir.path, file)).toString()).toBe('abc');
  for (const text of ['abd', 'abcd']) {
    await writeFile(path, text);
    await expect(readAsset(dir.path, file)).rejects.toMatchObject({ code: 'embedding.integrity' });
  }
  const download = vi.fn();
  await expect(
    installAssets(dir.path, 'ocr', download, AbortSignal.abort(), vi.fn()),
  ).rejects.toThrow();
  expect(download).not.toHaveBeenCalled();
});
