import { Box } from 'lucide-react';
import { Avatar, Tag, Timestamp } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { useBlocksT } from '../../use-blocks-t';
import { formatCount, namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { hasImage, ItemImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

/** Anything else with a name: a repository, a container, a model, an automation. */
export function ResourceItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const { place, key, sizeBytes, likes, labels = [], at } = item;
  const text = textOf(item);
  const [owner] = namesOf(item, 'owner', 'author');
  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={
        hasImage(item) ? (
          <ItemImage
            item={item}
            variant="thumb"
            className={detail ? 'size-10 shrink-0 rounded-xl' : 'size-8 shrink-0 rounded-lg'}
          />
        ) : (
          <IconTile icon={Box} detail={detail} />
        )
      }
    >
      <ItemTitle item={item} detail={detail} />
      {text ? <ItemText text={text} detail={detail} /> : null}
      <Facts>
        {item.state ? <ItemState state={item.state} /> : null}
        {key ? <span className="font-mono">{key}</span> : null}
        {place ? <Fact>{place}</Fact> : null}
        {owner ? <Fact icon={<Avatar name={owner} size="xs" aria-hidden />}>{owner}</Fact> : null}
        {sizeBytes === undefined ? null : <span>{formatBytes(sizeBytes, i18n.language)}</span>}
        {likes === undefined ? null : (
          <span>
            {t('service.likes', { count: likes, number: formatCount(likes, i18n.language) })}
          </span>
        )}
        {!detail && labels.length > 0 ? <Fact>{labels.slice(0, 3).join(', ')}</Fact> : null}
        {at ? <Timestamp date={at} /> : null}
      </Facts>
      {detail && labels.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {labels.map((label) => (
            <Tag key={label} variant="chip">
              {label}
            </Tag>
          ))}
        </div>
      ) : null}
    </ItemFrame>
  );
}
