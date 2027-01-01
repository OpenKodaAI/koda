import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementSize } from '@/design-system/charts';
import { cn } from '@/shared/lib/cn';
import { checkerboard } from '../checkerboard';
import { ImageArt } from './ImageArt';
import { ViewerBar } from './ViewerBar';
import { fitZoom } from './zoom';
import { ZoomControls } from './ZoomControls';

export interface ImageViewProps {
  src: string;
  width: number;
  height: number;
  transparent: boolean;
  hue: number;
  name: string;
}

/** An image at fit or any zoom, on a checkerboard when it has transparency, with its size. */
export function ImageView({ src, width, height, transparent, hue, name }: ImageViewProps) {
  const { t } = useTranslation('agents');
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [stage, size] = useElementSize<HTMLDivElement>();
  const fit = Math.min(fitZoom(size.width, width, 64, 2), fitZoom(size.height, height, 64, 2));
  const scale = zoom === 'fit' ? fit : zoom;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ViewerBar>
        <span className="text-xs text-fg-muted tabular">
          {t('viewer.dimensions', { width, height })}
          {transparent ? ` · ${t('viewer.transparent')}` : ''}
        </span>
        <ZoomControls
          zoom={scale}
          onZoomChange={setZoom}
          onFit={() => setZoom('fit')}
          fitted={zoom === 'fit'}
        />
      </ViewerBar>
      <div
        ref={stage}
        className={cn('min-h-0 flex-1 overflow-auto', transparent ? checkerboard : 'bg-inset')}
      >
        <div className="flex min-h-full min-w-max items-center justify-center p-8">
          <ImageArt
            src={src}
            name={name}
            hue={hue}
            drawWidth={width * scale}
            drawHeight={height * scale}
            className={transparent ? undefined : 'rounded-sm shadow-md'}
          />
        </div>
      </div>
    </div>
  );
}
