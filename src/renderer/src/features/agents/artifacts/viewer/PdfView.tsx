import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArtifactDocBlock } from '@/domain';
import { IconButton, ScrollArea } from '@/design-system/primitives';
import { useElementSize } from '@/design-system/charts';
import { cn } from '@/shared/lib/cn';
import { DocBlocks } from './DocBlocks';
import { Paper } from './Paper';
import { ViewerBar } from './ViewerBar';
import { fitZoom } from './zoom';
import { ZoomControls } from './ZoomControls';

export interface PdfViewProps {
  pages: ArtifactDocBlock[][];
}

/** One page at a time, a rail of page thumbnails, page x of y and zoom. */
export function PdfView({ pages }: PdfViewProps) {
  const { t } = useTranslation('agents');
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [stage, size] = useElementSize<HTMLDivElement>();
  const fitted = fitZoom(size.height, 860, 48);
  const scale = zoom === 'fit' ? fitted : zoom;
  const go = (next: number) => setPage(Math.max(0, Math.min(pages.length - 1, next)));

  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={t('viewer.pages')}
        className="hidden w-36 shrink-0 flex-col border-r border-line bg-surface md:flex"
      >
        <ScrollArea className="min-h-0 flex-1">
          <ol className="flex flex-col items-center gap-3 p-3">
            {pages.map((blocks, i) => (
              <li key={i} className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  aria-current={i === page ? 'page' : undefined}
                  aria-label={t('viewer.pageN', { n: i + 1 })}
                  onClick={() => setPage(i)}
                  className={cn(
                    'h-[121px] w-[90px] overflow-hidden rounded-sm border bg-raised outline-none focus-visible:outline-2 focus-visible:outline-ring',
                    i === page
                      ? 'border-accent ring-2 ring-accent/30'
                      : 'border-line hover:border-line-strong',
                  )}
                >
                  <div
                    className="pointer-events-none origin-top-left scale-[0.14] p-14"
                    style={{ width: 640 }}
                  >
                    <DocBlocks blocks={blocks} />
                  </div>
                </button>
                <span className="text-2xs text-fg-muted tabular">{i + 1}</span>
              </li>
            ))}
          </ol>
        </ScrollArea>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <ViewerBar>
          <div className="flex items-center gap-1">
            <IconButton
              size="xs"
              label={t('viewer.prevPage')}
              disabled={page === 0}
              onClick={() => go(page - 1)}
            >
              <ChevronLeft strokeWidth={1.75} />
            </IconButton>
            <span className="text-xs text-fg-secondary tabular">
              {t('viewer.pageOf', { n: page + 1, total: pages.length })}
            </span>
            <IconButton
              size="xs"
              label={t('viewer.nextPage')}
              disabled={page === pages.length - 1}
              onClick={() => go(page + 1)}
            >
              <ChevronRight strokeWidth={1.75} />
            </IconButton>
          </div>
          <ZoomControls
            zoom={scale}
            onZoomChange={setZoom}
            onFit={() => setZoom('fit')}
            fitted={zoom === 'fit'}
          />
        </ViewerBar>
        <div ref={stage} className="min-h-0 flex-1 overflow-auto bg-inset">
          <div className="flex min-h-full min-w-max justify-center p-6">
            <Paper number={page + 1} zoom={scale}>
              <DocBlocks blocks={pages[page] ?? []} />
            </Paper>
          </div>
        </div>
      </div>
    </div>
  );
}
