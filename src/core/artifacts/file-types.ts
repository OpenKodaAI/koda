import { extname } from 'node:path';
import type { Artifact, ArtifactType } from '@koda/contracts/entities/artifacts';
import { resolvePath } from '../guardrails';
import { languages } from './languages';

export type FileType = Pick<Artifact, 'kind' | 'type' | 'source' | 'extension'>;
export const VERSION_LIMIT = 50_000_000;

export function safeName(name: string) {
  if (!name || Buffer.byteLength(name) > 255 || /[\p{Cc}<>:"/\\|?*]/u.test(name)) return false;
  // Apply the same device-name and alternate-stream rules on every host without reading disk.
  try {
    resolvePath(name, { cwd: 'C:/', flavour: 'win32', realpath: (value) => value });
    return true;
  } catch {
    return false;
  }
}

const keywords: Record<ArtifactType, string> = {
  sheet: 'xlsx xlsm xls csv tsv ods gsheet',
  pdf: 'pdf',
  document: 'docx odt rtf gdoc',
  markdown: 'md markdown mdx',
  slides: 'pptx odp gslides',
  code: [...languages.keys()].join(' '),
  page: 'html htm',
  image: 'png jpg jpeg gif webp avif svg heic',
  chart: 'chart.json',
};
const kinds: Record<ArtifactType, Artifact['kind']> = {
  document: 'document',
  pdf: 'document',
  sheet: 'sheet',
  code: 'code',
  slides: 'slides',
  page: 'page',
  image: 'image',
  chart: 'image',
  markdown: 'document',
};
const types = new Map<string, ArtifactType>();
for (const [type, extensions] of Object.entries(keywords))
  for (const extension of extensions.split(' ')) types.set(extension, type as ArtifactType);
const microsoft = new Set(['docx', 'pptx', 'xlsx', 'xlsm', 'xls']);
const google = new Set(['gsheet', 'gdoc', 'gslides']);
const imageMime = new Map(Object.entries({ svg: 'svg+xml', jpg: 'jpeg' }));
const textMime = (mime: string) =>
  mime.startsWith('text/') ||
  ['application/xml', 'application/json', 'application/rtf'].includes(mime);

export const zipExtension = (extension: string) =>
  ['docx', 'pptx', 'xlsx', 'xlsm', 'odt', 'odp', 'ods'].includes(extension);
function matches(type: ArtifactType, ext: string, mime: string) {
  if (zipExtension(ext)) return mime === 'application/zip' || mime.startsWith('application/vnd.');
  if (ext === 'xls') return ['application/x-cfb', 'application/vnd.ms-excel'].includes(mime);
  if (type === 'pdf') return mime === 'application/pdf';
  if (type === 'image') return mime === 'image/' + (imageMime.get(ext) ?? ext);
  if (type === 'page') return mime === 'text/html' || mime === 'text/plain';
  return textMime(mime) && mime !== 'text/html';
}

/** What the ending of a name says. Nobody has looked at the bytes. */
export function byName(name: string): FileType | null {
  const extension = name.toLowerCase().endsWith('.chart.json')
    ? 'chart.json'
    : extname(name).slice(1).toLowerCase();
  const type = types.get(extension);
  if (!type) return null;
  const source = microsoft.has(extension)
    ? 'microsoft'
    : google.has(extension)
      ? 'google'
      : 'plain';
  return { type, extension, kind: kinds[type], source };
}

export function classify(title: string, mime: string): FileType | null {
  const file = byName(title);
  return file && matches(file.type, file.extension, mime) ? file : null;
}

const openCode = new Set(['txt', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'xml']);
export function openAction(name: string, mime: string, executable: boolean) {
  const file = classify(name, mime);
  if (!file || executable || file.extension === 'svg') return 'reveal';
  if (file.source === 'google') return 'url';
  if (file.type === 'page') return 'confirm';
  if (file.extension === 'xlsm') return 'workbook';
  return file.type === 'code' && !openCode.has(file.extension) ? 'reveal' : 'open';
}
