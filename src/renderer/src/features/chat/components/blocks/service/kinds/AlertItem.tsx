import { TriangleAlert } from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { formatCount, namesOf, textOf } from '../item-facts';
import { useBlocksT } from '../../use-blocks-t';
import { Fact, Facts } from '../parts/Facts';
import { Figures } from '../parts/Figures';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

/** An error, an incident or a monitor: how bad it is, how often it came and whom it reached. */
export function AlertItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const { state, count, users, at, place, key, priority } = item;
  const text = textOf(item);
  const [assignee] = namesOf(item, 'assignee', 'owner');
  const number = (value: number) => formatCount(value, i18n.language);

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={<IconTile icon={TriangleAlert} tone={state?.tone} detail={detail} />}
      aside={!detail && at ? <Timestamp date={at} className="text-xs leading-5" /> : undefined}
    >
      <ItemTitle item={item} detail={detail} lines={2} />
      <Facts>
        {state ? <ItemState state={state} /> : null}
        {priority ? <span>{priority}</span> : null}
        {key ? <span className="font-mono">{key}</span> : null}
        {place ? <Fact>{place}</Fact> : null}
        {assignee ? <Fact>{assignee}</Fact> : null}
        {!detail && count !== undefined ? (
          <span>{t('service.events', { count, number: number(count) })}</span>
        ) : null}
        {!detail && users !== undefined ? (
          <span>{t('service.users', { count: users, number: number(users) })}</span>
        ) : null}
      </Facts>
      {text ? <ItemText text={text} detail={detail} mono /> : null}
      {detail ? (
        <Figures
          items={[
            count !== undefined && { label: t('service.fact.events'), value: number(count) },
            users !== undefined && { label: t('service.fact.users'), value: number(users) },
            at !== undefined && {
              label: t('service.fact.lastSeen'),
              value: <Timestamp date={at} className="text-fg" />,
            },
          ]}
        />
      ) : null}
    </ItemFrame>
  );
}
