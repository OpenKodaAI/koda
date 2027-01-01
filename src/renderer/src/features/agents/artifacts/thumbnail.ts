import type { ArtifactContent, ArtifactDocBlock, ArtifactType } from '@/domain';
import { hueColor } from '@/design-system/mascots';
import { hues } from '@/design-system/tokens';

/** One quiet hue per file type, so a gallery reads by colour before it reads by name. */
export const artifactTypeHues: Record<ArtifactType, number> = {
  document: hues.blue,
  pdf: hues.red,
  sheet: hues.green,
  slides: hues.orange,
  chart: hues.violet,
  image: hues.pink,
  code: hues.indigo,
  markdown: hues.teal,
  page: hues.amber,
};

/**
 * Tile background for a type: the type's hue mixed into the raised surface at the theme's soft
 * tint strength (low chroma on dark, pale on light).
 */
export function artifactTint(type: ArtifactType): string {
  const hue = hueColor(artifactTypeHues[type], { l: 0.7, c: 0.12 });
  return `color-mix(in oklab, ${hue} calc(var(--tint-soft) * 1.15), var(--color-raised))`;
}

/** The type's hue at text strength, for glyphs on the tile. */
export function artifactInk(type: ArtifactType): string {
  return `color-mix(in oklab, ${hueColor(artifactTypeHues[type], { l: 0.7, c: 0.13 })} 70%, var(--color-fg))`;
}

/** Content trimmed to what a thumbnail crop can show, plus the page count for page stacks. */
export interface ThumbnailContent {
  content: ArtifactContent;
  pages: number;
}

const LIMITS = { blocks: 6, listItems: 4, tableRows: 6, sheetRows: 14, sheetCols: 6, lines: 18 };

const trimBlocks = (blocks: ArtifactDocBlock[]): ArtifactDocBlock[] =>
  blocks.slice(0, LIMITS.blocks).map((block) => {
    if (block.kind === 'list') return { ...block, items: block.items.slice(0, LIMITS.listItems) };
    if (block.kind === 'table') return { ...block, rows: block.rows.slice(0, LIMITS.tableRows) };
    return block;
  });

/** Keeps only the first page, sheet, slide or lines: thumbnails never render hidden content. */
export function trimForThumbnail(content: ArtifactContent): ThumbnailContent {
  switch (content.type) {
    case 'document':
    case 'pdf':
      return {
        content: { ...content, pages: [trimBlocks(content.pages[0] ?? [])] },
        pages: content.pages.length,
      };
    case 'sheet': {
      const first = content.sheets[0];
      const sheets = first
        ? [
            {
              ...first,
              rows: first.rows
                .slice(0, LIMITS.sheetRows)
                .map((row) => row.slice(0, LIMITS.sheetCols)),
            },
          ]
        : [];
      return { content: { ...content, sheets }, pages: 1 };
    }
    case 'slides':
      return { content: { ...content, slides: content.slides.slice(0, 1) }, pages: 1 };
    case 'code':
      return {
        content: { ...content, code: content.code.split('\n').slice(0, LIMITS.lines).join('\n') },
        pages: 1,
      };
    case 'markdown':
      return {
        content: {
          ...content,
          markdown: content.markdown.split('\n').slice(0, LIMITS.lines).join('\n'),
        },
        pages: 1,
      };
    case 'page':
      return { content: { ...content, blocks: trimBlocks(content.blocks) }, pages: 1 };
    default:
      return { content, pages: 1 };
  }
}

/** Age of a file for the meta line: "just now", "12 min ago", "2h ago", "3d ago", then a date. */
export type ArtifactAge =
  { unit: 'now' } | { unit: 'minutes' | 'hours' | 'days'; count: number } | { unit: 'date' };

export function artifactAge(iso: string, now: Date = new Date()): ArtifactAge {
  const seconds = (now.getTime() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return { unit: 'now' };
  if (seconds < 3600) return { unit: 'minutes', count: Math.floor(seconds / 60) };
  if (seconds < 86_400) return { unit: 'hours', count: Math.floor(seconds / 3600) };
  if (seconds < 7 * 86_400) return { unit: 'days', count: Math.floor(seconds / 86_400) };
  return { unit: 'date' };
}
