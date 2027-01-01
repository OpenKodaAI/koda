import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { recognizer } from './ocr';
import * as assets from './assets';

const create = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', () => ({ createWorker: create }));

it('uses language codes and an explicit local directory after verifying OCR data', async () => {
  const cache = resolve('fixture');
  const verified = vi
    .spyOn(assets, 'cached')
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  await expect(recognizer(cache)).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  await recognizer(cache);
  expect(verified).toHaveBeenCalledWith(cache, 'ocr');
  expect(create).toHaveBeenCalledExactlyOnceWith(
    'eng+por',
    1,
    expect.objectContaining({
      langPath: assets.assetPath(cache, 'ocr'),
      gzip: false,
      cacheMethod: 'none',
    }),
  );
});
