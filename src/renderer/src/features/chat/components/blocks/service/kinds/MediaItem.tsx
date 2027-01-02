import { AudioLines, Box, Clapperboard, Image, type LucideIcon } from 'lucide-react';
import { Progress, Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatPercent } from '@/shared/lib/format';
import { linkTarget } from '../../links/link-target';
import { VideoLength } from '../../media/VideoLength';
import { useBlocksT } from '../../use-blocks-t';
import { textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { ItemFrame, ItemTile } from '../parts/ItemFrame';
import { asksFirst, hasImage, ItemImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import { NoImage } from '../parts/NoImage';
import { isGone, useServiceCard, type ServiceItemProps } from '../service-card';

type Media = NonNullable<ServiceItemProps['item']['media']>;

const icons: Record<Media, LucideIcon> = {
  image: Image,
  video: Clapperboard,
  audio: AudioLines,
  model: Box,
};

interface PreviewProps {
  item: ServiceItemProps['item'];
  onOpen: () => void;
  className?: string;
}

/** The picture, or how far it is. A video, a sound and a model say what they are. */
function Preview({ item, onOpen, className }: PreviewProps) {
  const { t } = useBlocksT();
  const gone = isGone(useServiceCard(), item);
  const { media = 'image', progress, durationSeconds, url, title } = item;
  const Icon = icons[media];
  const frame = cn('relative w-full overflow-hidden bg-control', className);

  if (progress !== undefined && progress < 100) {
    const ratio = progress / 100;
    return (
      <div className={cn(frame, 'flex flex-col justify-end gap-1.5 p-3')}>
        <span className="flex items-center justify-between gap-2 text-xs text-fg-secondary tabular">
          {t('service.making')}
          <span>{formatPercent(ratio)}</span>
        </span>
        <Progress value={ratio} aria-label={`${t('service.making')} · ${title}`} />
      </div>
    );
  }
  // The chat has the still and not the video: that one opens at the service.
  const away = media !== 'image' && url && !gone && !item.remoteImage;
  return (
    <div className={frame}>
      {away ? (
        <a {...linkTarget(url)} tabIndex={-1} aria-hidden className="block size-full">
          {hasImage(item) ? (
            <ItemImage item={item} className="size-full" />
          ) : (
            <NoImage icon={Icon} className="size-full rounded-none bg-transparent" />
          )}
        </a>
      ) : hasImage(item) ? (
        <ItemImage item={item} onOpen={onOpen} className="size-full" />
      ) : (
        <NoImage icon={Icon} className="size-full rounded-none bg-transparent" />
      )}
      {media === 'image' || asksFirst(item) ? null : durationSeconds !== undefined &&
        media === 'video' ? (
        <VideoLength seconds={durationSeconds} />
      ) : (
        <span className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-1 rounded-sm bg-canvas/75 px-1.5 py-0.5 text-2xs font-medium text-fg backdrop-blur-sm">
          <Icon strokeWidth={1.75} aria-hidden className="size-3" />
          {t(`service.media.${media}`)}
        </span>
      )}
    </div>
  );
}

export function MediaItem({ item, detail, onOpen }: ServiceItemProps & { onOpen: () => void }) {
  const { t } = useBlocksT();
  const text = textOf(item);
  const facts = (
    <Facts>
      {item.state ? <ItemState state={item.state} /> : null}
      {item.media && item.media !== 'image' && asksFirst(item) ? (
        <span>{t(`service.media.${item.media}`)}</span>
      ) : null}
      {item.place ? <Fact>{item.place}</Fact> : null}
      {item.at ? <Timestamp date={item.at} /> : null}
    </Facts>
  );
  if (detail) {
    return (
      <ItemFrame
        item={item}
        detail
        cover={
          <Preview
            item={item}
            onOpen={onOpen}
            className={cn(
              'max-h-96 [&_img]:object-contain',
              item.media === 'video' ? 'aspect-video' : 'aspect-[4/3]',
            )}
          />
        }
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
      picture={<Preview item={item} onOpen={onOpen} className="aspect-[4/3] rounded-lg" />}
    >
      <ItemTitle item={item} detail={false} quiet />
      {facts}
    </ItemTile>
  );
}
