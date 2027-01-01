import type { KnowledgeItem, KnowledgeSourceBrand } from '@/domain';
import type { IntegrationBrand } from '@/design-system/brands';

export type { KnowledgeSourceBrand };

/** Tools that can be connected as a knowledge source, in the order they are offered. */
export const knowledgeSources = [
  'google-drive',
  'onedrive',
  'sharepoint',
  'dropbox',
  'notion',
  'confluence',
  'github',
  'gitlab',
  'bitbucket',
] as const satisfies readonly (KnowledgeSourceBrand & IntegrationBrand)[];

export function missingReading(
  types: string[],
  options: Pick<KnowledgeItem, 'readImages' | 'transcribeMedia'>,
) {
  if (options.readImages === 'off' && types.some((type) => type.startsWith('image/')))
    return 'indexing.chooseImages';
  if (!options.transcribeMedia && types.some((type) => /^(audio|video)\//.test(type)))
    return 'indexing.chooseAudio';
  return null;
}

export function normalizeUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const FORGES = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org']);

/** Whether an address names a whole Git repository: `….git`, or `owner/name` on a known forge. */
export function isRepository(value: string): boolean {
  const url = URL.parse(value);
  if (!url) return false;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.at(-1)?.endsWith('.git')) return true;
  return FORGES.has(url.hostname.replace(/^www\./, '')) && parts.length === 2;
}

export function fileItem(file: { name: string; size: number }, now: string): KnowledgeItem {
  return {
    id: crypto.randomUUID(),
    kind: 'file',
    name: file.name,
    location: file.name,
    sizeBytes: file.size,
    status: 'indexing',
    addedAt: now,
  };
}

export function linkItem(url: string, now: string): KnowledgeItem {
  return {
    id: crypto.randomUUID(),
    kind: 'link',
    name: url.replace(/^https?:\/\//i, ''),
    location: url,
    status: 'indexing',
    addedAt: now,
  };
}

/** Brands already connected among `items`. */
export function connectedSources(items: KnowledgeItem[]): Set<KnowledgeSourceBrand> {
  const brands = new Set<KnowledgeSourceBrand>();
  for (const item of items) if (item.source) brands.add(item.source.brand);
  return brands;
}
