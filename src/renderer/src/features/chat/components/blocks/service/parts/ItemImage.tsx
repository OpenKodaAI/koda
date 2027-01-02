import { useState } from 'react';
import type { ServiceItem } from '@/domain';
import { useBlobUrl } from '@/services';
import { cn } from '@/shared/lib/cn';
import { Lightbox } from '../../media/Lightbox';
import { RemoteImage } from '../../media/RemoteImage';
import { useBlocksT } from '../../use-blocks-t';

export const hasImage = (item: ServiceItem) => Boolean(item.image ?? item.remoteImage);

/** The place of the picture asks before it loads: nothing may stand over its words. */
export const asksFirst = (item: ServiceItem) => Boolean(item.remoteImage) && !item.image;

export interface ItemImageProps {
  item: ServiceItem;
  /** `thumb`: the small picture of a row. */
  variant?: 'tile' | 'thumb';
  /** Says what the picture is; without it the title beside it does. */
  alt?: string;
  /** Opens the picture large. It is then a button. */
  onOpen?: () => void;
  className?: string;
}

function StoredImage({
  src,
  alt = '',
  className,
}: {
  src: string;
  alt?: string;
  className?: string;
}) {
  const stored = src.startsWith('koda-blob://');
  const { url } = useBlobUrl(stored ? src : undefined);
  const shown = stored ? url : src;
  return shown ? (
    <img src={shown} alt={alt} loading="lazy" className={cn('bg-inset object-cover', className)} />
  ) : (
    <span aria-hidden className={cn('block bg-inset', className)} />
  );
}

/** The picture of an item: the one in the Core, or the place of one that waits for a click. */
export function ItemImage({ item, variant = 'tile', alt, onOpen, className }: ItemImageProps) {
  const { t } = useBlocksT();
  if (item.image && onOpen) {
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label={t('images.open', { alt: item.title })}
        className={cn(
          'block overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          className,
        )}
      >
        <StoredImage src={item.image} className="size-full" />
      </button>
    );
  }
  if (item.image) return <StoredImage src={item.image} alt={alt} className={className} />;
  return item.remoteImage ? (
    <RemoteImage remote={item.remoteImage} alt={alt} variant={variant} className={className} />
  ) : null;
}

/** The picture of one item, which opens large by itself. */
export function ZoomImage(props: Omit<ItemImageProps, 'onOpen' | 'variant'>) {
  const [open, setOpen] = useState<number | null>(null);
  const { image, title } = props.item;
  return (
    <>
      <ItemImage {...props} onOpen={() => setOpen(0)} />
      {image ? (
        <Lightbox
          images={[{ id: 'item', src: image, alt: title, width: 0, height: 0 }]}
          index={open}
          onIndexChange={setOpen}
        />
      ) : null}
    </>
  );
}
