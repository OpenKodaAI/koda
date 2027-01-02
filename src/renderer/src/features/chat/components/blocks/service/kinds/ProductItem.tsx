import { Package } from 'lucide-react';
import { useBlocksT } from '../../use-blocks-t';
import { formatPrice, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame, ItemTile } from '../parts/ItemFrame';
import { hasImage, ZoomImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import { NoImage } from '../parts/NoImage';
import type { ServiceItemProps } from '../service-card';

/** A product of a shop: its picture, its price and how many are left. */
export function ProductItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const { amount, stock, place, key } = item;
  const text = textOf(item);
  const pictured = hasImage(item);
  const price = amount ? formatPrice(amount, i18n.language) : undefined;
  const facts = (
    <Facts>
      {stock === undefined ? null : stock > 0 ? (
        <span>{t('service.stock', { count: stock })}</span>
      ) : (
        <span className="text-danger">{t('service.noStock')}</span>
      )}
      {item.state ? <ItemState state={item.state} /> : null}
      {place ? <Fact>{place}</Fact> : null}
      {key ? <span className="font-mono">{key}</span> : null}
    </Facts>
  );

  if (detail) {
    return (
      <ItemFrame
        item={item}
        detail
        lead={
          pictured ? (
            <ZoomImage
              item={item}
              className="size-32 shrink-0 rounded-xl max-md:size-24 [&_img]:object-cover"
            />
          ) : (
            <IconTile icon={Package} detail />
          )
        }
      >
        <ItemTitle item={item} detail />
        {price ? <p className="text-xl text-fg tabular">{price}</p> : null}
        {facts}
        {text ? <ItemText text={text} detail /> : null}
      </ItemFrame>
    );
  }
  return (
    <ItemTile
      item={item}
      picture={
        pictured ? (
          <ZoomImage item={item} className="aspect-[4/3] w-full rounded-lg" />
        ) : (
          <NoImage icon={Package} className="aspect-[4/3]" />
        )
      }
    >
      <ItemTitle item={item} detail={false} />
      {price ? <p className="text-sm text-fg tabular">{price}</p> : null}
      {facts}
    </ItemTile>
  );
}
