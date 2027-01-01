import { KodaError } from '../../kernel';
import { RenderBlockInputSchema, type RenderableBlock } from './render-schemas';

/**
 * The checks of L08 §5.11 that Zod's shape cannot state: action hrefs (an app route or an
 * `http(s)` URL, else `tool.invalid_href`), table row widths and chart series lengths, existing
 * agents in visuals, and the URLs a block names (which make it class `network`, L03 §5.10).
 * Failures are `tool.invalid_block` with the path of the bad field.
 */

/** An app route: an absolute path of the renderer's router, no scheme, no `//` authority. */
const APP_ROUTE = /^\/(?!\/)[A-Za-z0-9/_\-.~%?=&:]*$/;

export function invalidBlock(path: string): KodaError {
  return new KodaError('tool.invalid_block', { detail: path, params: { path } });
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

function checkHref(href: string | undefined, path: string): void {
  if (href === undefined) return;
  if (APP_ROUTE.test(href) || isHttpUrl(href)) return;
  throw new KodaError('tool.invalid_href', { detail: path, params: { path } });
}

/** `https://…` sources are remote; `blb_`/`art_` ids and paths are local (L08 §5.11). */
export type SourceKind = 'remote' | 'blob' | 'artifact' | 'path';

export function sourceKind(source: string): SourceKind {
  if (/^[a-z][a-z0-9+.-]*:/i.test(source) && !/^[A-Za-z]:[\\/]/.test(source)) {
    if (source.startsWith('https://') && isHttpUrl(source)) return 'remote';
    throw new KodaError('tool.invalid_block', { detail: 'source scheme' });
  }
  if (/^blb_[0-9a-f]{64}$/.test(source)) return 'blob';
  if (/^art_[0-9A-HJKMNP-TV-Z]{26}$/.test(source)) return 'artifact';
  return 'path';
}

/** Every remote URL the block names: link targets, previews, images and sources. */
export function remoteUrls(block: RenderableBlock): string[] {
  switch (block.type) {
    case 'link':
      return [block.url];
    case 'links':
      return [...block.urls];
    case 'sources':
      return block.sources.map((s) => s.url);
    case 'images':
      return block.images.map((i) => i.source).filter((s) => s.startsWith('https://'));
    case 'cards':
      return block.cards.flatMap((c) =>
        c.image !== undefined && c.image.startsWith('https://') ? [c.image] : [],
      );
    default:
      return [];
  }
}

/** Every local file the block reads: image and file paths (not blobs or remote URLs). */
export function localSources(
  block: RenderableBlock,
  artifact?: (id: string) => string | undefined,
): string[] {
  const local = (s: string | undefined) => {
    if (s === undefined) return [];
    try {
      const kind = sourceKind(s);
      if (kind === 'artifact') {
        const value = artifact?.(s);
        return value ? [value] : [];
      }
      return kind === 'path' ? [s] : [];
    } catch {
      return [];
    }
  };
  switch (block.type) {
    case 'images':
      return block.images.flatMap((i) => local(i.source));
    case 'cards':
      return block.cards.flatMap((c) => local(c.image));
    case 'file':
      return local(block.source);
    default:
      return [];
  }
}

/** Sources opened by this block. Retry and explain receive untyped input. */
export function renderTargets(input: unknown, artifact?: (id: string) => string | undefined) {
  const parsed = RenderBlockInputSchema.safeParse(input);
  if (!parsed.success) return { paths: [], urls: [] };
  const { block } = parsed.data;
  return { paths: localSources(block, artifact), urls: remoteUrls(block) };
}

function checkSource(source: string, path: string): void {
  try {
    sourceKind(source);
  } catch {
    throw invalidBlock(path);
  }
}

type Visual = { kind: string; agentId?: string } | undefined;

export function checkBlock(block: RenderableBlock, agentExists: (id: string) => boolean): void {
  const visual = (v: Visual, path: string) => {
    if (v?.kind === 'agent' && (v.agentId === undefined || !agentExists(v.agentId)))
      throw invalidBlock(`${path}.agentId`);
  };
  switch (block.type) {
    case 'cards':
      block.cards.forEach((card, i) => {
        checkHref(card.action?.href, `block.cards.${i}.action.href`);
        visual(card.visual, `block.cards.${i}.visual`);
        if (card.image !== undefined) checkSource(card.image, `block.cards.${i}.image`);
      });
      return;
    case 'list':
      block.items.forEach((item, i) => {
        checkHref(item.action?.href, `block.items.${i}.action.href`);
        visual(item.visual, `block.items.${i}.visual`);
      });
      return;
    case 'table':
      block.rows.forEach((row, i) => {
        if (row.length !== block.columns.length) throw invalidBlock(`block.rows.${i}`);
      });
      return;
    case 'chart':
      block.series.forEach((series, i) => {
        if (series.values.length !== block.labels.length)
          throw invalidBlock(`block.series.${i}.values`);
      });
      return;
    case 'link':
      if (!isHttpUrl(block.url)) throw invalidBlock('block.url');
      return;
    case 'links':
      block.urls.forEach((url, i) => {
        if (!isHttpUrl(url)) throw invalidBlock(`block.urls.${i}`);
      });
      return;
    case 'sources':
      block.sources.forEach((s, i) => {
        if (!isHttpUrl(s.url)) throw invalidBlock(`block.sources.${i}.url`);
      });
      return;
    case 'images':
      block.images.forEach((image, i) => checkSource(image.source, `block.images.${i}.source`));
      return;
    case 'file': {
      const kind = sourceKind(block.source);
      if (kind === 'blob' || kind === 'remote') throw invalidBlock('block.source');
      return;
    }
    case 'stats':
      return;
  }
}
