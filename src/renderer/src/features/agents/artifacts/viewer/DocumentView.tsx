import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArtifactDocBlock } from '@/domain';
import { useElementSize } from '@/design-system/charts';
import { DocBlocks } from './DocBlocks';
import { Paper } from './Paper';
import { ViewerBar } from './ViewerBar';
import { fitZoom } from './zoom';
import { ZoomControls } from './ZoomControls';

export interface DocumentViewProps {
  pages: ArtifactDocBlock[][];
}

/** A text document as paginated paper, pages stacked, with zoom. */
export function DocumentView({ pages }: DocumentViewProps) {
  const { t } = useTranslation('agents');
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [stage, size] = useElementSize<HTMLDivElement>();
  const scale = zoom === 'fit' ? fitZoom(size.width, 640) : zoom;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewerBar>
        <span className="text-xs text-fg-muted tabular">
          {t('viewer.pageCount', { count: pages.length })}
        </span>
        <ZoomControls
          zoom={scale}
          onZoomChange={setZoom}
          onFit={() => setZoom('fit')}
          fitted={zoom === 'fit'}
        />
      </ViewerBar>
      <div ref={stage} className="min-h-0 flex-1 overflow-auto bg-inset">
        <div className="flex min-w-max flex-col items-center gap-6 p-6">
          {pages.map((blocks, i) => (
            <Paper key={i} number={i + 1} zoom={scale}>
              <DocBlocks blocks={blocks} />
            </Paper>
          ))}
        </div>
      </div>
    </div>
  );
}
