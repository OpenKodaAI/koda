import { resolve } from 'node:path';
import { assetPath, cached } from './assets';
import { MODEL_FILES } from './models';

export async function recognizer(cacheDir: string) {
  const langPath = resolve(assetPath(cacheDir, 'ocr'));
  if (!(await cached(cacheDir, 'ocr'))) throw new Error('integrity');
  const { createWorker } = await import('tesseract.js');
  // Tesseract.js 7 loads byte objects but its initializer joins their data as names.
  // Explicit codes plus an absolute local path also prevent its default CDN fallback.
  const langs = MODEL_FILES.ocr.map((file) => file.name.split('.')[0]).join('+');
  return createWorker(langs, 1, {
    langPath,
    cacheMethod: 'none',
    gzip: false,
    errorHandler: () => {},
  });
}
