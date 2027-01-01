import { KodaError } from '../kernel';
import type { FileRow } from './attachment-store';
import type { Derivatives } from './derivatives';
import type { UploadResources } from './resources';
import { FILE_BYTES } from './media-schema';
import { readBlob } from './source';
import { isOffice } from './office';
import { officeType } from './sniff';
import type { AttachmentPart } from './ports';

const MAX_INLINE = 100_000;
const TRUNCATED = '\n[Truncated. Use read_attachment for the rest.]';

export type TokenClipper = (
  text: string,
  maxTokens: number,
) => { text: string; truncated: boolean };

function formatOf(mime: string) {
  if (mime === 'text/html') return 'html';
  if (mime === officeType('docx')) return 'docx';
  if (isOffice(mime)) return 'office';
  return undefined;
}

function pages(range: string, pageCount: number) {
  if (range.length > 1000) throw new KodaError('rpc.invalid_input');
  const intervals = range.split(',').map((part) => {
    const match = /^\s*(\d{1,6})(?:\s*-\s*(\d{1,6}))?\s*$/.exec(part);
    if (!match) throw new KodaError('rpc.invalid_input');
    const first = Number(match[1]);
    const last = Number(match[2] ?? first);
    if (first < 1 || last < first || last > pageCount) throw new KodaError('rpc.invalid_input');
    return { first, last };
  });
  // Expand disjoint intervals only once, even for a list of overlapping large ranges.
  let next = 1;
  const selected: number[] = [];
  for (const { first, last } of intervals.sort((a, b) => a.first - b.first)) {
    next = Math.max(next, first);
    while (next <= last) selected.push(next++);
  }
  return selected;
}
export function filePart(file: FileRow, data: Uint8Array): AttachmentPart {
  return { type: 'file', filename: file.name, mediaType: file.mime, data };
}
export const textPart = (text: string): AttachmentPart => ({ type: 'text', text });
export const placeholder = (file: FileRow) =>
  `[file ${file.name}, ${file.mime}, ${file.sizeBytes} bytes]`;

export function createDocumentParts(
  deps: UploadResources,
  cache: Derivatives,
  truncate: TokenClipper,
) {
  function clipped(text: string) {
    // Bound tokenizer work on untrusted documents before counting the exact token prefix.
    const piece = text.slice(0, 400_000);
    const result = truncate(piece, 20_000);
    return result.text + (result.truncated || piece.length < text.length ? TRUNCATED : '');
  }
  async function text(
    file: FileRow,
    check: () => void,
    inline: boolean,
    signal?: AbortSignal,
    range?: string,
  ) {
    const { blobId: source, mime } = file;
    if (mime === 'application/pdf') {
      const selected = range === undefined ? undefined : pages(range, file.pageCount ?? 0);
      const params = range?.replace(/\s+/g, '') ?? 'all';
      const value = await cache.text(
        { source, kind: 'pdf-text', params },
        async () => {
          const bytes = await readBlob(deps, source);
          check();
          return deps.media.pdf(bytes, selected, signal);
        },
        check,
      );
      return inline ? clipped(value) : value;
    }
    const format = formatOf(mime);
    if (format) {
      const bytes = await readBlob(
        deps,
        source,
        FILE_BYTES,
        format === 'html' ? undefined : { mime, signal },
      );
      check();
      const value = await deps.media.markdown(bytes, format, signal);
      return inline ? clipped(value) : value;
    }
    return plain(file, check, inline);
  }
  async function plain(file: FileRow, check: () => void, inline: boolean) {
    const { mime, blobId: source } = file;
    if (
      mime.startsWith('text/') ||
      ['application/json', 'application/xml', 'application/javascript'].includes(mime)
    ) {
      const bytes = await readBlob(deps, source);
      check();
      const value = bytes.toString('utf8', 0, inline ? 4 * (MAX_INLINE + 1) : bytes.length);
      return inline && value.length > MAX_INLINE ? value.slice(0, MAX_INLINE) + TRUNCATED : value;
    }
    return placeholder(file);
  }
  return { text };
}
