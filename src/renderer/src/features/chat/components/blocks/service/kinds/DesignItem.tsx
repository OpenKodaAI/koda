import { Frame } from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame, ItemTile } from '../parts/ItemFrame';
import { hasImage, ZoomImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import { NoImage } from '../parts/NoImage';
import type { ServiceItemProps } from '../service-card';

/** A frame or a file of a design tool: the picture says most of it. */
export function DesignItem({ item, detail }: ServiceItemProps) {
  const text = textOf(item);
  const [editor] = namesOf(item, 'author', 'owner');
  const facts = (
    <Facts>
      {item.state ? <ItemState state={item.state} /> : null}
      {item.place ? <Fact>{item.place}</Fact> : null}
      {editor ? <Fact>{editor}</Fact> : null}
      {item.at ? <Timestamp date={item.at} /> : null}
    </Facts>
  );
  if (detail) {
    const pictured = hasImage(item);
    return (
      <ItemFrame
        item={item}
        detail
        cover={
          pictured ? (
            <ZoomImage item={item} className="aspect-[16/10] w-full [&_img]:object-contain" />
          ) : undefined
        }
        lead={pictured ? undefined : <IconTile icon={Frame} detail />}
      >
        <ItemTitle item={item} detail />
        {facts}
        {text ? <ItemText text={text} detail /> : null}
      </ItemFrame>
    );
  }
  return (
    <ItemTile
      item={item}
      picture={
        hasImage(item) ? (
          <ZoomImage item={item} className="aspect-[16/10] w-full rounded-lg" />
        ) : (
          <NoImage icon={Frame} className="aspect-[16/10]" />
        )
      }
    >
      <ItemTitle item={item} detail={false} />
      {facts}
    </ItemTile>
  );
}
