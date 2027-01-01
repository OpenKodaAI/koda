import { useBlobUrl } from '@/services';
interface Props {
  src?: string;
  className?: string;
  name?: string;
  fit?: 'contain' | 'cover';
  drawWidth?: number;
  drawHeight?: number;
  hue: number;
}
export function ImageArt({
  className,
  src,
  name,
  fit = 'contain',
  drawWidth,
  drawHeight,
  hue,
}: Props) {
  const image = useBlobUrl(src);
  if (!image.url)
    return (
      <div
        aria-label={name}
        className="size-full"
        style={{ backgroundColor: 'hsl(' + hue + ' 20% 75% / 0.2)' }}
      />
    );
  return (
    <img
      className={className}
      src={image.url}
      alt={name ?? ''}
      draggable={false}
      style={{ width: drawWidth ?? '100%', height: drawHeight ?? '100%', objectFit: fit }}
    />
  );
}
