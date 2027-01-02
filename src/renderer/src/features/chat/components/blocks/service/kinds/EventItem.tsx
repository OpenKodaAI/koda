import { CalendarDays, MapPin } from 'lucide-react';
import { useNow } from '@/shared/live';
import { useDates } from '@/shared/preferences';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../../use-blocks-t';
import { eventTime, namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import { People } from '../parts/People';
import type { ServiceItemProps } from '../service-card';

/** The day of an event as a leaf of a calendar. */
function DateTile({ at, allDay, detail }: { at: string; allDay?: boolean; detail: boolean }) {
  const own = useDates();
  const dates = allDay ? own.in('UTC') : own;
  return (
    <time
      dateTime={at}
      aria-hidden
      className={cn(
        'flex shrink-0 flex-col items-center justify-center rounded-xl bg-control tabular',
        detail ? 'size-14' : 'size-11',
      )}
    >
      <span className="text-2xs leading-3 text-fg-muted uppercase">
        {dates.words(at, { month: 'short' }).replace('.', '')}
      </span>
      <span className={cn('text-fg', detail ? 'text-xl' : 'text-lg leading-5')}>
        {dates.words(at, { day: 'numeric' })}
      </span>
    </time>
  );
}

/** An event: its day, its time in the zone of the person, where it is and who comes. */
export function EventItem({ item, detail }: ServiceItemProps) {
  const { t } = useBlocksT();
  const dates = useDates();
  const now = useNow(60_000);
  const when = eventTime(item, dates, now, t('service.allDay'));
  const guests = namesOf(item, 'attendee', 'owner', 'to');
  const text = textOf(item);

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={
        item.at ? (
          <DateTile at={item.at} allDay={item.allDay} detail={detail} />
        ) : (
          <IconTile icon={CalendarDays} detail={detail} />
        )
      }
    >
      <ItemTitle item={item} detail={detail} />
      {when ? (
        <p className="text-sm text-fg-secondary tabular" title={dates.zone}>
          {when.day} · {when.time}
        </p>
      ) : null}
      <Facts>
        {item.state ? <ItemState state={item.state} /> : null}
        {item.location ? (
          <Fact icon={<MapPin strokeWidth={1.75} aria-hidden />}>{item.location}</Fact>
        ) : null}
        {item.place ? <Fact>{item.place}</Fact> : null}
        {!detail && guests.length > 0 ? <People names={guests} detail={false} /> : null}
      </Facts>
      {detail && guests.length > 0 ? <People names={guests} detail /> : null}
      {detail && text ? <ItemText text={text} detail /> : null}
    </ItemFrame>
  );
}
