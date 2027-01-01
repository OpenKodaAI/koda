import { parentPort } from 'node:worker_threads';
import { extname } from 'node:path';
import type { PreviewTask, InlineTask } from './preview-task.ts';
import { inlineDocument } from './frame-document.ts';
import { languages } from './languages.ts';
import { sheet, slides } from './spreadsheets.ts';
import { page, documentPreview, pdf } from './pages.ts';
import { image } from './tint.ts';

function decode(bytes: Uint8Array, limit: number) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, limit), {
    stream: bytes.length > limit,
  });
}

function code(input: PreviewTask, ext: string) {
  const limit = 512_000;
  const text = decode(input.bytes, limit);
  const lines = text.split('\n');
  const shown = lines.slice(0, input.purpose === 'thumbnail' ? 40 : 10_000);
  const truncated = input.bytes.length > limit || lines.length > shown.length;
  return {
    type: 'code',
    language: languages.get(ext) ?? 'text',
    code: shown.join('\n'),
    ...(truncated ? { truncated: true } : {}),
  };
}

async function preview(input: PreviewTask) {
  const ext = extname(input.title).slice(1).toLowerCase();
  if (['gsheet', 'gdoc', 'gslides', 'rtf', 'xls', 'ods', 'odp'].includes(ext)) return null;
  switch (input.type) {
    case 'markdown': {
      const text = decode(input.bytes, 1_000_000);
      return {
        type: 'markdown',
        markdown: input.purpose === 'thumbnail' ? text.split('\n', 40).join('\n') : text,
      };
    }
    case 'code':
      return code(input, ext);
    case 'chart':
      return { ...(JSON.parse(decode(input.bytes, 1_000_000)) as object), type: 'chart' };
    case 'sheet':
      return sheet(input, ext);
    case 'slides':
      return slides(input);
    case 'document':
      return documentPreview(input, ext);
    case 'pdf':
      return pdf(input);
    case 'page':
      return page(input);
    case 'image':
      return image(input, ext);
  }
}

parentPort?.on('message', async (input: PreviewTask | InlineTask) => {
  try {
    parentPort?.postMessage(
      input.type === 'page-inline' ? await inlineDocument(input) : await preview(input),
    );
  } catch {
    parentPort?.postMessage(null);
  } finally {
    if (input.type === 'page-inline') input.port.close();
  }
});
