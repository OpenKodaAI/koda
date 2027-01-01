import type { ModelProfile } from '../entities/model';

const MB = 1_000_000;
export const MAX_AUDIO_BYTES = 25 * MB;
export const MAX_AUDIO_MS = 10 * 60_000;
const MAX_PDF_BYTES = 32 * MB;
const MAX_PDF_PAGES = 100;

export function acceptsNativeFile(
  file: { mime: string; sizeBytes: number; pageCount?: number | null | undefined },
  model: Pick<ModelProfile, 'input' | 'pdfLimits'>,
): boolean {
  if (file.mime.startsWith('audio/'))
    return model.input.includes('audio') && file.sizeBytes <= MAX_AUDIO_BYTES;
  const pages = file.pageCount;
  if (file.mime !== 'application/pdf' || !model.input.includes('pdf') || !pages || pages < 1)
    return false;
  const { maxPages = MAX_PDF_PAGES, maxBytes = MAX_PDF_BYTES } = model.pdfLimits ?? {};
  return (
    pages <= Math.min(maxPages, MAX_PDF_PAGES) &&
    file.sizeBytes <= Math.min(maxBytes, MAX_PDF_BYTES)
  );
}
