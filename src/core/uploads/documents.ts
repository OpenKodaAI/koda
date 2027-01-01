import { FILE_BYTES, MAX_DOC_CHARS, type DocumentFormat } from './media-schema.ts';

export async function pdfDocument(bytes: Uint8Array) {
  const { getDocumentProxy } = await import('unpdf');
  return getDocumentProxy(bytes, { useSystemFonts: false, disableFontFace: true, verbosity: 0 });
}

export async function pdfText(bytes: Uint8Array, pages?: number[]) {
  const { extractText } = await import('unpdf');
  const doc = await pdfDocument(bytes);
  try {
    const { text } = await extractText(doc, pages ? { pages } : {});
    return text.join('\n\f\n').slice(0, MAX_DOC_CHARS);
  } finally {
    await doc.loadingTask.destroy();
  }
}

async function asMarkdown(html: string) {
  const { default: Turndown } = await import('turndown');
  const converter = new Turndown({ headingStyle: 'atx' });
  converter.remove([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'template',
    'noscript',
    'img',
    'nav',
  ]);
  return converter.turndown(html).slice(0, MAX_DOC_CHARS);
}

async function mainContent(bytes: Uint8Array, format: 'article' | 'html') {
  const { Defuddle } = await import('defuddle/node');
  const html = new TextDecoder().decode(bytes);
  const article = await Defuddle(html, undefined, {
    removeImages: true,
    useAsync: false,
    fetch: async () => {
      throw new Error();
    },
  });
  // Standalone fragments such as a single heading may have no identifiable article.
  if (format === 'article') return (article.content || html).slice(0, MAX_DOC_CHARS);
  return (await asMarkdown(article.content)) || asMarkdown(html);
}

export async function markdown(bytes: Uint8Array, format: DocumentFormat) {
  if (format === 'html' || format === 'article') return mainContent(bytes, format);
  if (format === 'docx') {
    const { default: mammoth } = await import('mammoth');
    const result = await mammoth.convertToHtml(
      { buffer: Buffer.from(bytes) },
      {
        externalFileAccess: false,
        includeEmbeddedStyleMap: false,
        convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
      },
    );
    return asMarkdown(result.value);
  }
  const { parseOffice } = await import('officeparser');
  const ast = await parseOffice(Buffer.from(bytes), {
    extractAttachments: false,
    ocr: false,
    decompressionLimits: {
      maxUncompressedBytes: FILE_BYTES,
      maxZipEntries: 2000,
      maxTableCells: 500000,
      maxXmlElements: 500000,
      maxRepeatedContent: MAX_DOC_CHARS,
    },
  });
  return (await ast.to('md')).value.slice(0, MAX_DOC_CHARS);
}
