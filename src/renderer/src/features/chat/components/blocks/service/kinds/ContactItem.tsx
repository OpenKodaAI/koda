import { Avatar, Timestamp } from '@/design-system/primitives';
import { linkTarget } from '../../links/link-target';
import { useBlocksT } from '../../use-blocks-t';
import { namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { Figures } from '../parts/Figures';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

function Email({ address }: { address: string }) {
  return (
    <a {...linkTarget(`mailto:${address}`)} className="rounded-xs hover:underline">
      {address}
    </a>
  );
}

/** A person or a company of a customer list, and how to reach them. */
export function ContactItem({ item, detail }: ServiceItemProps) {
  const { t } = useBlocksT();
  const { title, email, phone, company, place, at, image } = item;
  const text = textOf(item);
  const [owner] = namesOf(item, 'owner', 'assignee');
  const src = image?.startsWith('data:') ? image : undefined;

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={<Avatar name={title} src={src} size={detail ? 'xl' : 'lg'} aria-hidden />}
    >
      <ItemTitle item={item} detail={detail} />
      <Facts>
        {company ? <Fact>{company}</Fact> : null}
        {item.state ? <ItemState state={item.state} /> : null}
        {!detail && email ? (
          <Fact>
            <Email address={email} />
          </Fact>
        ) : null}
        {!detail && phone ? <span>{phone}</span> : null}
        {detail && at ? <Timestamp date={at} /> : null}
      </Facts>
      {detail && text ? <ItemText text={text} detail /> : null}
      {detail ? (
        <Figures
          items={[
            email
              ? { label: t('service.fact.email'), value: <Email address={email} /> }
              : undefined,
            phone ? { label: t('service.fact.phone'), value: phone } : undefined,
            place ? { label: t('service.fact.place'), value: place } : undefined,
            owner ? { label: t('service.fact.owner'), value: owner } : undefined,
          ]}
        />
      ) : null}
    </ItemFrame>
  );
}
