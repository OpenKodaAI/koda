import { Clapperboard } from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { linkTarget } from '../../links/link-target';
import { formatAudioTime } from '../../media/audio';
import { VideoLength } from '../../media/VideoLength';
import { useBlocksT } from '../../use-blocks-t';
import { formatCount, namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { ItemFrame, ItemTile } from '../parts/ItemFrame';
import { asksFirst, hasImage, ItemImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import { NoImage } from '../parts/NoImage';
import { isGone, useServiceCard, type ServiceItemProps } from '../service-card';

/** The still of a video with its length. It opens the video, which the chat does not have. */
function Still({ item, className }: { item: ServiceItemProps['item']; className: string }) {
  const gone = isGone(useServiceCard(), item);
  const picture = hasImage(item) ? (
    <ItemImage item={item} className="size-full" />
  ) : (
    <NoImage icon={Clapperboard} className="size-full rounded-none" />
  );
  return (
    <div className={className}>
      {item.url && !gone && !item.remoteImage ? (
        // The title beside it is the same link, so this one is only for the pointer.
        <a {...linkTarget(item.url)} tabIndex={-1} aria-hidden className="block size-full">
          {picture}
        </a>
      ) : (
        picture
      )}
      {item.durationSeconds === undefined || asksFirst(item) ? null : (
        <VideoLength seconds={item.durationSeconds} />
      )}
    </div>
  );
}

/** A video of a channel: its still, its length, and how many watched and liked it. */
export function VideoItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const { views, likes, at, place } = item;
  const [author] = namesOf(item, 'author', 'owner', 'from');
  const channel = place ?? author;
  const text = textOf(item);
  const number = (value: number) => formatCount(value, i18n.language);
  const facts = (
    <Facts>
      {channel ? <Fact>{channel}</Fact> : null}
      {item.state ? <ItemState state={item.state} /> : null}
      {item.durationSeconds !== undefined && asksFirst(item) ? (
        <span>{formatAudioTime(item.durationSeconds)}</span>
      ) : null}
      {views === undefined ? null : (
        <span>{t('service.views', { count: views, number: number(views) })}</span>
      )}
      {likes === undefined ? null : (
        <span>{t('service.likes', { count: likes, number: number(likes) })}</span>
      )}
      {at ? <Timestamp date={at} /> : null}
    </Facts>
  );
  if (detail) {
    return (
      <ItemFrame
        item={item}
        detail
        cover={<Still item={item} className="relative aspect-video w-full" />}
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
        <Still item={item} className="relative aspect-video w-full overflow-hidden rounded-lg" />
      }
    >
      <ItemTitle item={item} detail={false} lines={2} />
      {facts}
    </ItemTile>
  );
}
