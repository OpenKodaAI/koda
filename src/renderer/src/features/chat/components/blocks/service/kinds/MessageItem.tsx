import { Mail, Paperclip } from 'lucide-react';
import { Avatar, StatusDot, Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../../use-blocks-t';
import { namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import { isGone, useServiceCard, type ServiceItemProps } from '../service-card';

/** A mail or a message of a chat: who wrote it, what it is about, and how it begins. */
export function MessageItem({ item, detail }: ServiceItemProps) {
  const { t } = useBlocksT();
  const [from] = namesOf(item, 'from', 'author');
  const to = namesOf(item, 'to');
  const text = textOf(item);
  const { at, place, attachments } = item;
  const gone = isGone(useServiceCard(), item);
  const unread = item.unread && !gone;
  const receivers = to.length > 0 ? t('service.to', { names: to.join(', ') }) : undefined;
  // What the person sent has no sender: the one who gets it is the face of it.
  const face = from ?? to[0];
  const bold = unread ? 'font-medium text-fg' : 'text-fg-secondary';

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={
        face ? (
          <Avatar name={face} size={detail ? 'xl' : 'lg'} aria-hidden />
        ) : (
          <IconTile icon={Mail} detail={detail} />
        )
      }
      aside={
        at || unread ? (
          <span className="flex h-5 items-center gap-1.5 text-xs">
            {at ? <Timestamp date={at} /> : null}
            {unread ? <StatusDot tone="info" label={t('service.unread')} /> : null}
          </span>
        ) : null
      }
    >
      {from || receivers || place ? (
        <p className="flex min-w-0 items-baseline gap-1.5 text-sm">
          {from ? <span className={cn('truncate', bold)}>{from}</span> : null}
          {from ? null : <span className={cn('truncate', bold)}>{receivers}</span>}
          {place ? <span className="truncate text-xs text-fg-muted">{place}</span> : null}
        </p>
      ) : null}
      {detail && from && receivers ? (
        <p className="truncate text-xs text-fg-muted">{receivers}</p>
      ) : null}
      <div className={cn(detail && 'pt-2')}>
        <ItemTitle item={item} detail={detail} quiet={!detail && !unread} />
      </div>
      {text ? <ItemText text={text} detail={detail} /> : null}
      <Facts>
        {item.state ? <ItemState state={item.state} /> : null}
        {attachments ? (
          <Fact icon={<Paperclip strokeWidth={1.75} aria-hidden />}>
            {t('service.attachments', { count: attachments })}
          </Fact>
        ) : null}
      </Facts>
    </ItemFrame>
  );
}
