import { useState } from 'react';
import { cn } from '@/shared/lib/cn';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { Lightbox } from './Lightbox';
import { RemoteImage } from './RemoteImage';
import { VideoLength } from './VideoLength';

const MAX_TILES = 4;

/** Grid classes for the mosaic, and which tile (if any) spans the large slot. */
export function mosaicLayout(count: number): { grid: string; feature: boolean } {
  if (count <= 1) return { grid: 'grid-cols-1', feature: false };
  if (count === 2) return { grid: 'grid-cols-2', feature: false };
  if (count === 3) return { grid: 'grid-cols-3 grid-rows-2', feature: true };
  return { grid: 'grid-cols-2 grid-rows-2', feature: false };
}

export interface ImagesBlockProps {
  block: BlockOf<'images'>;
}

/**
 * A gallery of images. One item shows large; three make a mosaic with the first one
 * featured; four or more a 2×2 grid ending in "+N". A still of a video says how long that
 * is. Everything opens in the lightbox.
 */
export function ImagesBlock({ block }: ImagesBlockProps) {
  const { t } = useBlocksT();
  const [open, setOpen] = useState<number | null>(null);
  const { images } = block;
  const single = images.length === 1;
  const tiles = images.slice(0, MAX_TILES);
  const extra = images.length - tiles.length;
  const layout = mosaicLayout(images.length);

  return (
    <>
      <div className={cn('grid max-w-xl gap-1', layout.grid, !single && 'aspect-[16/10]')}>
        {tiles.map((image, index) => {
          const isLast = index === tiles.length - 1 && extra > 0;
          const featured = layout.feature && index === 0;
          if (image.remote && !isLast) {
            // Not loaded by the Core: a placeholder, not a button that opens an empty viewer.
            return (
              <RemoteImage
                key={image.id}
                remote={image.remote}
                alt={image.alt}
                className={cn(
                  'min-h-24 overflow-hidden',
                  single ? 'w-full max-w-md rounded-xl' : 'size-full rounded-lg',
                  featured && 'col-span-2 row-span-2',
                )}
              />
            );
          }
          const label = isLast
            ? t('images.more', { count: extra })
            : t('images.open', { alt: image.alt });
          return (
            <button
              key={image.id}
              type="button"
              onClick={() => setOpen(index)}
              aria-label={label}
              className={cn(
                'group relative min-h-0 overflow-hidden bg-inset outline-none focus-visible:ring-2 focus-visible:ring-line-strong',
                'transition-transform duration-(--duration-fast) ease-out active:scale-[0.99]',
                single ? 'w-fit max-w-full rounded-xl' : 'rounded-lg',
                featured && 'col-span-2 row-span-2',
              )}
            >
              <img
                src={image.src}
                alt={image.alt}
                width={image.width}
                height={image.height}
                loading="lazy"
                className={cn(
                  'block transition-[transform,opacity] duration-(--duration-slow) ease-out group-hover:scale-[1.02]',
                  single ? 'h-auto max-h-105 w-auto max-w-full' : 'size-full object-cover',
                )}
              />
              {image.video && !isLast ? (
                <VideoLength seconds={image.video.durationSeconds} />
              ) : null}
              {isLast ? (
                <span className="absolute inset-0 flex items-center justify-center bg-canvas/70 text-xl font-semibold text-fg backdrop-blur-[2px]">
                  +{extra}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <Lightbox images={images} index={open} onIndexChange={setOpen} />
    </>
  );
}
