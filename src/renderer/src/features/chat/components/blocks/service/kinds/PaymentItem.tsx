import { Receipt } from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { useNow } from '@/shared/live';
import { useDates } from '@/shared/preferences';
import { useBlocksT } from '../../use-blocks-t';
import { dueDay, formatPrice, namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

/** An invoice, an order or a charge: the amount first, then how it stands and whose it is. */
export function PaymentItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const dates = useDates();
  const now = useNow(60_000);
  const { amount, state, dueAt, at, key, count, email } = item;
  const [customer] = namesOf(item, 'customer', 'to');
  const text = textOf(item);
  const price = amount ? formatPrice(amount, i18n.language) : undefined;

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={detail ? undefined : <IconTile icon={Receipt} detail={false} />}
      aside={
        !detail && price ? (
          <span className="text-sm font-medium text-fg tabular">{price}</span>
        ) : undefined
      }
    >
      {detail && price ? <p className="text-2xl text-fg tabular">{price}</p> : null}
      <ItemTitle item={item} detail={detail} quiet={detail && price !== undefined} />
      <Facts>
        {state ? <ItemState state={state} /> : null}
        {customer ? <Fact>{customer}</Fact> : null}
        {detail && email ? <Fact>{email}</Fact> : null}
        {key ? <span className="font-mono">{key}</span> : null}
        {count === undefined ? null : <span>{t('service.units', { count })}</span>}
        {dueAt ? <span>{t('service.due', { day: dueDay(dueAt, dates, now) })}</span> : null}
        {at ? <Timestamp date={at} /> : null}
      </Facts>
      {detail && text ? <ItemText text={text} detail /> : null}
    </ItemFrame>
  );
}
