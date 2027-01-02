import { FileText } from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { hasImage, ItemImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

/** A page of a wiki: how it begins, where it is and who changed it last. */
export function PageItem({ item, detail }: ServiceItemProps) {
  const text = textOf(item);
  const [editor] = namesOf(item, 'author', 'owner');
  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={<IconTile icon={FileText} detail={detail} />}
      cover={
        detail && hasImage(item) ? (
          <ItemImage item={item} className="aspect-[4/1] min-h-24 w-full" />
        ) : undefined
      }
    >
      <ItemTitle item={item} detail={detail} />
      <Facts>
        {item.state ? <ItemState state={item.state} /> : null}
        {item.place ? <Fact>{item.place}</Fact> : null}
        {editor ? <Fact>{editor}</Fact> : null}
        {item.at ? <Timestamp date={item.at} /> : null}
      </Facts>
      {text ? (
        <div className={detail ? 'pt-2' : undefined}>
          <ItemText text={text} detail={detail} lines={2} />
        </div>
      ) : null}
    </ItemFrame>
  );
}
