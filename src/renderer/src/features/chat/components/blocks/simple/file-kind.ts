import { hues } from '@/design-system/tokens';

export type FileKind =
  'pdf' | 'image' | 'audio' | 'video' | 'archive' | 'sheet' | 'slides' | 'code' | 'doc' | 'other';

/** Office and Workspace formats drawn with their product logo. */
export type FileBrand =
  'excel' | 'word' | 'powerpoint' | 'google-sheets' | 'google-docs' | 'google-slides';

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

const codeExtensions = ['ts', 'tsx', 'js', 'jsx', 'json', 'py', 'go', 'rs', 'sh', 'yml', 'yaml'];

/** Coarse file kind from a MIME type and name, for the icon and label. */
export function fileKind(mime: string, name: string): FileKind {
  const ext = extensionOf(name);
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (/zip|tar|gzip|compressed/.test(mime) || ['zip', 'tgz', 'gz'].includes(ext)) return 'archive';
  if (/spreadsheet|csv|excel/.test(mime) || ['csv', 'xlsx', 'xls', 'gsheet'].includes(ext))
    return 'sheet';
  if (/presentation|powerpoint/.test(mime) || ['pptx', 'ppt', 'key', 'gslides'].includes(ext))
    return 'slides';
  if (codeExtensions.includes(ext)) return 'code';
  if (/word|document|text/.test(mime) || ['docx', 'doc', 'md', 'txt', 'gdoc'].includes(ext))
    return 'doc';
  return 'other';
}

const brands: Record<string, FileBrand> = {
  xlsx: 'excel',
  xls: 'excel',
  docx: 'word',
  doc: 'word',
  pptx: 'powerpoint',
  ppt: 'powerpoint',
  gsheet: 'google-sheets',
  gdoc: 'google-docs',
  gslides: 'google-slides',
};

/** The product whose logo marks this file (Word, Excel, Google Docs…), if any. */
export function fileBrand(mime: string, name: string): FileBrand | undefined {
  const brand = brands[extensionOf(name)];
  if (brand) return brand;
  if (mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel') return 'excel';
  if (mime.includes('wordprocessingml') || mime === 'application/msword') return 'word';
  if (mime.includes('presentationml') || mime === 'application/vnd.ms-powerpoint')
    return 'powerpoint';
  return undefined;
}

/** One quiet hue per kind, matching the artifact tiles (sheets green, PDFs red, docs blue…). */
export const fileKindHues: Record<FileKind, number | null> = {
  pdf: hues.red,
  image: hues.pink,
  audio: hues.violet,
  video: hues.violet,
  archive: hues.amber,
  sheet: hues.green,
  slides: hues.orange,
  code: hues.indigo,
  doc: hues.blue,
  other: null,
};

/** Upper-case extension for a format label ("XLSX"), or empty when the name has none. */
export function formatLabel(name: string): string {
  const ext = extensionOf(name);
  return ext.length > 0 && ext.length <= 5 ? ext.toUpperCase() : '';
}

/** Shortens long names in the middle, keeping the extension: "pricing-pa…-v2.pdf". */
export function middleTruncate(name: string, max = 32): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : '';
  const base = ext ? name.slice(0, dot) : name;
  const keep = max - ext.length - 1;
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  return `${base.slice(0, head)}…${base.slice(base.length - tail)}${ext}`;
}
