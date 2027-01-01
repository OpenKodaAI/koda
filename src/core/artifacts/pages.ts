import type { Block, ContentOf, PreviewTask } from './preview-task.ts';

const PAGE_CHARS = 3000;
const MAX_TEXT = 8_000_000;
type Page = Block[];
interface NodeView {
  textContent: string | null;
  tagName: string;
  querySelectorAll(selector: string): ArrayLike<NodeView>;
  remove(): void;
}
const text = (node: NodeView) => (node.textContent ?? '').replace(/\s+/g, ' ').trim();
const select = (node: NodeView, selector: string) => Array.from(node.querySelectorAll(selector));

function parseBlock(node: NodeView): Block {
  const tag = node.tagName.toLowerCase();
  if (tag === 'table')
    return { kind: 'table', rows: select(node, 'tr').map((row) => select(row, 'td,th').map(text)) };
  if (tag === 'ul' || tag === 'ol')
    return { kind: 'list', ordered: tag === 'ol', items: select(node, 'li').map(text) };
  const kind = tag === 'h1' ? 'h1' : tag.startsWith('h') ? 'h2' : 'p';
  return { kind, text: text(node) };
}

async function htmlBlocks(html: string) {
  const { parseHTML } = await import('linkedom');
  const doc = (parseHTML(`<html><body>${html}</body></html>`) as unknown as { document: NodeView })
    .document;
  for (const item of select(
    doc,
    'script,style,template,noscript,iframe,object,embed,head,link,title',
  ))
    item.remove();
  const body = select(doc, 'body')[0];
  if (!body) return [];
  const nested = new Set(select(body, 'table p,li p,li ul,li ol'));
  const blocks = select(body, 'h1,h2,h3,h4,h5,h6,p,ul,ol,table')
    .filter((node) => !nested.has(node))
    .map(parseBlock);
  return blocks.length ? blocks : text(body) ? [{ kind: 'p' as const, text: text(body) }] : [];
}

function paginate(blocks: Block[]) {
  const pages: Page[] = [];
  let current: Page = [];
  let count = 0;
  function add(block: Block, length: number) {
    if (count && count + length > PAGE_CHARS) {
      pages.push(current);
      current = [];
      count = 0;
    }
    current.push(block);
    count += length;
  }
  for (const block of blocks) {
    if (!('text' in block)) {
      add(block, JSON.stringify(block).length);
      continue;
    }
    for (let i = 0; i < block.text.length; i += PAGE_CHARS) {
      const text = block.text.slice(i, i + PAGE_CHARS);
      add({ ...block, text }, text.length);
    }
  }
  if (current.length) pages.push(current);
  return pages;
}

function paragraphs(text: string): Page {
  return text
    .split(/\n\s*\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ kind: 'p', text: line }));
}

export async function page(input: PreviewTask): Promise<ContentOf<'page'>> {
  const html = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
  const { Defuddle } = await import('defuddle/node');
  const article = await Defuddle(html, undefined, {
    removeImages: true,
    useAsync: false,
    fetch: async () => {
      throw new Error();
    },
  });
  const { parseHTML } = await import('linkedom');
  const doc = (parseHTML(html) as unknown as { document: NodeView }).document;
  const title = select(doc, 'title')[0];
  const main = await htmlBlocks(article.content);
  const blocks = main.length ? main : await htmlBlocks(html);
  return {
    type: 'page',
    url: input.title,
    title: title ? text(title) : article.title || input.title,
    blocks: input.purpose === 'thumbnail' ? blocks.slice(0, 40) : blocks,
  };
}

async function word(bytes: Uint8Array) {
  const { default: mammoth } = await import('mammoth');
  const { value } = await mammoth.convertToHtml(
    { buffer: Buffer.from(bytes) },
    {
      externalFileAccess: false,
      includeEmbeddedStyleMap: false,
      styleMap: ["br[type='page'] => hr:fresh", 'p.Heading1 => h1:fresh', 'p.Heading2 => h2:fresh'],
      convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
    },
  );
  const pages: Page[] = [];
  for (const part of value.slice(0, MAX_TEXT).split(/<hr\s*\/?>/i)) {
    pages.push(...paginate(await htmlBlocks(part)));
  }
  return pages;
}

async function odt(bytes: Uint8Array) {
  const { parseOffice } = await import('officeparser');
  const ast = await parseOffice(Buffer.from(bytes), {
    extractAttachments: false,
    ocr: false,
    decompressionLimits: {
      maxUncompressedBytes: 50_000_000,
      maxZipEntries: 2000,
      maxTableCells: 500000,
      maxXmlElements: 500000,
      maxRepeatedContent: MAX_TEXT,
    },
  });
  return paginate(paragraphs((await ast.to('text')).value.slice(0, MAX_TEXT)));
}

export async function documentPreview(
  input: PreviewTask,
  ext: string,
): Promise<ContentOf<'document'>> {
  const pages = await (ext === 'docx' ? word(input.bytes) : odt(input.bytes));
  return { type: 'document', pages: input.purpose === 'thumbnail' ? pages.slice(0, 1) : pages };
}

export async function pdf(input: PreviewTask): Promise<ContentOf<'pdf'>> {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const doc = await getDocumentProxy(input.bytes, {
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const length = Math.min(doc.numPages, input.purpose === 'thumbnail' ? 1 : 200);
    const { text } = await extractText(doc, { pages: Array.from({ length }, (_, i) => i + 1) });
    return { type: 'pdf', pages: text.map(paragraphs) };
  } finally {
    await doc.loadingTask.destroy();
  }
}
