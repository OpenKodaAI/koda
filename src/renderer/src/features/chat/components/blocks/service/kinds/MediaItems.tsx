import { useState } from 'react';
import { Lightbox } from '../../media/Lightbox';
import { itemKey } from '../item-facts';
import type { ServiceItemProps } from '../service-card';
import { MediaItem } from './MediaItem';

type Item = ServiceItemProps['item'];

/** What a service made, as a gallery: the pictures open in one viewer and follow each other there. */
export function MediaItems({ items, detail }: { items: Item[]; detail: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const pictures = items.flatMap((item, index) =>
    item.image
      ? [{ id: itemKey(item, index), src: item.image, alt: item.title, width: 0, height: 0 }]
      : [],
  );
  const tiles = items.map((item, index) => {
    const key = itemKey(item, index);
    return (
      <MediaItem
        key={key}
        item={item}
        detail={detail}
        onOpen={() => setOpen(pictures.findIndex(({ id }) => id === key))}
      />
    );
  });
  return (
    <>
      {detail ? tiles : <div className="grid grid-cols-2 gap-x-3 gap-y-4 p-4 pt-2.5">{tiles}</div>}
      <Lightbox images={pictures} index={open} onIndexChange={setOpen} />
    </>
  );
}
