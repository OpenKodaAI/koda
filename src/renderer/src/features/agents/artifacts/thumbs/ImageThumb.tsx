import { cn } from '@/shared/lib/cn';
import { checkerboard } from '../checkerboard';
import { ImageArt } from '../viewer/ImageArt';

export interface ImageThumbProps {
  src?: string;
  transparent: boolean;
  hue: number;
}

/** The image itself: cover-fitted, or a cut-out on a checkerboard when it has transparency. */
export function ImageThumb({ src, transparent, hue }: ImageThumbProps) {
  return (
    <div className={cn('absolute inset-0', transparent && checkerboard, transparent && 'p-[14%]')}>
      <ImageArt src={src} hue={hue} fit={transparent ? 'contain' : 'cover'} />
    </div>
  );
}
