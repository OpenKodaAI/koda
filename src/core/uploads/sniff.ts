import { extname } from 'node:path';
import { type Inspection } from './media-schema.ts';

const textTypes = new Map(
  Object.entries({
    txt: 'text/plain',
    log: 'text/plain',
    md: 'text/markdown',
    markdown: 'text/markdown',
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    css: 'text/css',
    xml: 'application/xml',
    js: 'text/javascript',
    mjs: 'text/javascript',
    ts: 'text/typescript',
    tsx: 'text/tsx',
    jsx: 'text/jsx',
    py: 'text/x-python',
    sh: 'text/x-shellscript',
    go: 'text/x-go',
    java: 'text/x-java',
    rs: 'text/x-rust',
    rb: 'text/x-ruby',
    c: 'text/x-c',
    cpp: 'text/x-c++',
    sql: 'text/x-sql',
    yaml: 'text/yaml',
    yml: 'text/yaml',
  }),
);
const types = new Map(
  Object.entries({
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    svg: 'image/svg+xml',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    tiff: 'image/tiff',
    avif: 'image/avif',
    heic: 'image/heic',
    zip: 'application/zip',
    pdf: 'application/pdf',
    json: 'application/json',
    htm: 'text/html',
    html: 'text/html',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    webm: 'audio/webm',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    mp4: 'video/mp4',
    exe: 'application/x-msdownload',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    odt: 'application/vnd.oasis.opendocument.text',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    odp: 'application/vnd.oasis.opendocument.presentation',
    ...Object.fromEntries(textTypes),
  }),
);

function textMime(bytes: Uint8Array, extension: string) {
  const sample = bytes.subarray(0, 8192);
  if (sample.includes(0)) return 'application/octet-stream';
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true })
      .decode(sample, { stream: bytes.length > sample.length })
      .trimStart();
  } catch {
    return 'application/octet-stream';
  }
  if (/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) return 'image/svg+xml';
  if (/^<(?:!doctype\s+html|html|body|head|article|div|p|h[1-6])[\s>]/i.test(text))
    return 'text/html';
  if (extension === 'json' && /^(?:\[|\{|true|false|null|"|-?\d)/.test(text))
    return 'application/json';
  return textTypes.get(extension) ?? 'text/plain';
}

function executable(bytes: Buffer, mime: string) {
  return (
    /^application\/(?:x-(?:executable|msdownload|mach-binary|dosexec|elf|pie-executable)|vnd.microsoft.portable-executable)$/.test(
      mime,
    ) ||
    bytes.subarray(0, 2).toString('latin1') === '#!' ||
    /^(?:4d5a|7f454c46|feedface|feedfacf|cefaedfe|cffaedfe|cafebabe)/.test(
      bytes.subarray(0, 4).toString('hex'),
    )
  );
}

export function mismatch(name: string, mime: string, actualExtension?: string) {
  const extension = extname(name).slice(1).toLowerCase();
  if (!extension || actualExtension === extension) return false;
  if (extension === 'webm' && mime === 'video/webm') return false;
  return types.get(extension) !== mime;
}

export async function sniff(bytes: Uint8Array, name: string): Promise<Inspection> {
  const { fileTypeFromBuffer } = await import('file-type');
  const sample = Buffer.from(bytes.subarray(0, 4100));
  // ZIP structure is validated by storage before any Office document is opened.
  const magic = sample.subarray(0, 4).toString('hex');
  const zip = ['504b0304', '504b0506', '504b0708'].includes(magic);
  const detected = zip
    ? { ext: 'zip', mime: 'application/zip' }
    : await fileTypeFromBuffer(sample).catch(() => undefined);
  let mime = detected?.mime ?? textMime(bytes, extname(name).slice(1).toLowerCase());
  if (mime === 'application/xml' && textMime(bytes, 'xml') === 'image/svg+xml')
    mime = 'image/svg+xml';
  const flags: Inspection['flags'] = {};
  if (mismatch(name, mime, detected?.ext)) flags.extension_mismatch = true;
  if (executable(sample, mime)) flags.executable = true;
  return { mime, flags };
}

export function officeType(name: string): string | undefined {
  return types.get(name);
}
