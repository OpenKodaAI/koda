import { memo, useCallback, useState, type ReactNode } from 'react';
import type { Artifact, ArtifactContent } from '@/domain';
import { useElementSize } from '@/design-system/charts';

import { cn } from '@/shared/lib/cn';
import { ArtifactTypeIcon } from './ArtifactTypeIcon';
import { artifactInk, artifactTint, type ThumbnailContent } from './thumbnail';
import { useThumbnailContent } from './thumbnail-content';
import { ChartThumb } from './thumbs/ChartThumb';
import { CodeThumb } from './thumbs/CodeThumb';
import { DocThumb } from './thumbs/DocThumb';
import { ImageThumb } from './thumbs/ImageThumb';
import { MarkdownThumb } from './thumbs/MarkdownThumb';
import { PageThumb } from './thumbs/PageThumb';
import { SheetThumb } from './thumbs/SheetThumb';
import { SlidesThumb } from './thumbs/SlidesThumb';
import { STAGE } from './thumbs/stage';
import { useInView } from './use-in-view';

export interface ArtifactThumbnailProps {
  artifact: Artifact;
  /** `tile` adds the format mark and the hover lift; `row` is the small list version. */
  size?: 'tile' | 'row';
  className?: string;
}

/** The miniature drawn on the stage for each kind of content (images fill the tile instead). */
function miniature(artifact: Artifact, { content, pages }: ThumbnailContent): ReactNode {
  switch (content.type) {
    case 'document':
      return <DocThumb blocks={content.pages[0] ?? []} />;
    case 'pdf':
      return <DocThumb blocks={content.pages[0] ?? []} pages={pages} stack />;
    case 'markdown':
      return <MarkdownThumb markdown={content.markdown} />;
    case 'sheet':
      return <SheetThumb sheet={content.sheets[0]} />;
    case 'slides':
      return <SlidesThumb slide={content.slides[0]} />;
    case 'chart':
      return <ChartThumb title={artifact.title} labels={content.labels} series={content.series} />;
    case 'code':
      return <CodeThumb name={artifact.title} code={content.code} />;
    case 'page':
      return <PageThumb url={content.url} blocks={content.blocks} />;
    default:
      return null;
  }
}

interface LoadedProps {
  artifact: Artifact;
  width: number;
  size: 'tile' | 'row';
}

/** Loads the trimmed content and draws it scaled to the tile; calm while loading. */
function Loaded({ artifact, width, size }: LoadedProps) {
  const resource = useThumbnailContent(artifact);
  if (resource.status === 'loading') return null;
  const data = resource.status === 'ready' ? resource.data : undefined;
  if (!data) return <Glyph artifact={artifact} small={size === 'row'} />;
  if (data.content.type === 'image') {
    return (
      <ImageThumb src={data.src} transparent={data.content.transparent} hue={data.content.hue} />
    );
  }
  return (
    <>
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ ...STAGE, transform: `scale(${width / STAGE.width})` }}
      >
        <div
          className={cn(
            'absolute inset-0',
            size === 'tile' &&
              'transition-transform duration-(--duration-base) ease-out group-hover:-translate-y-2.5 motion-reduce:transition-none',
          )}
        >
          {miniature(artifact, data)}
        </div>
      </div>
      {cropped.has(data.content.type) ? (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5"
          style={{ background: fade(artifactTint(artifact.type)) }}
        />
      ) : null}
    </>
  );
}

/** Types whose miniature runs past the bottom edge and fades out there. */
const cropped = new Set<ArtifactContent['type']>([
  'document',
  'pdf',
  'markdown',
  'sheet',
  'code',
  'page',
]);

/** Eased fade to the tile colour so the crop never shows a hard edge. */
const fade = (tint: string) =>
  `linear-gradient(to bottom, color-mix(in oklab, ${tint} 0%, transparent), color-mix(in oklab, ${tint} 35%, transparent) 45%, color-mix(in oklab, ${tint} 80%, transparent) 75%, ${tint})`;

function Glyph({ artifact, small = false }: { artifact: Artifact; small?: boolean }) {
  return (
    <span
      className="absolute inset-0 flex items-center justify-center"
      style={{ color: artifactInk(artifact.type) }}
    >
      <ArtifactTypeIcon artifact={artifact} size={small ? 16 : 32} color />
    </span>
  );
}

/**
 * A miniature of the artifact's real content (first page, sheet corner, first slide, the image…)
 * on a tile tinted by file type. Mounts its content only once scrolled near the viewport, and
 * never takes focus or pointer events.
 */
export const ArtifactThumbnail = memo(function ArtifactThumbnail({
  artifact,
  size = 'tile',
  className,
}: ArtifactThumbnailProps) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [measure, box] = useElementSize<HTMLDivElement>();
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      setNode(element);
      measure(element);
    },
    [measure],
  );
  const visible = useInView(node);
  // The bytes are on the host until the person opens the file, so a glance does not fetch them.
  const near = visible && box.width > 0;
  return (
    <div
      ref={ref}
      aria-hidden
      data-artifact-type={artifact.type}
      className={cn('pointer-events-none relative isolate overflow-hidden select-none', className)}
      style={{ background: artifactTint(artifact.type) }}
    >
      {near && artifact.onHost ? <Glyph artifact={artifact} small={size === 'row'} /> : null}
      {near && !artifact.onHost ? (
        <Loaded artifact={artifact} width={box.width} size={size} />
      ) : null}
      {size === 'tile' ? (
        <span className="absolute bottom-2.5 left-2.5 flex size-6 items-center justify-center rounded-md bg-raised text-fg-secondary shadow-sm">
          <ArtifactTypeIcon artifact={artifact} size={14} color />
        </span>
      ) : null}
    </div>
  );
});
