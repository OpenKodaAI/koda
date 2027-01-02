import type { ComponentType } from 'react';
import type { ServiceItem } from '@/domain';
import { itemKey } from './item-facts';
import { AlertItem } from './kinds/AlertItem';
import { ContactItem } from './kinds/ContactItem';
import { DeploymentItem } from './kinds/DeploymentItem';
import { DesignItem } from './kinds/DesignItem';
import { EventItem } from './kinds/EventItem';
import { FileItem } from './kinds/FileItem';
import { IssueItem } from './kinds/IssueItem';
import { MediaItems } from './kinds/MediaItems';
import { MessageItem } from './kinds/MessageItem';
import { PageItem } from './kinds/PageItem';
import { PaymentItem } from './kinds/PaymentItem';
import { ProductItem } from './kinds/ProductItem';
import { ResourceItem } from './kinds/ResourceItem';
import { RowsItem } from './kinds/RowsItem';
import { VideoItem } from './kinds/VideoItem';
import type { ServiceItemProps } from './service-card';

type Kind = ServiceItem['kind'];

/** Every kind has its own drawing: a new one fails to compile until it is here. */
const drawings: Record<Exclude<Kind, 'media'>, ComponentType<ServiceItemProps>> = {
  message: MessageItem,
  event: EventItem,
  file: FileItem,
  issue: IssueItem,
  page: PageItem,
  design: DesignItem,
  deployment: DeploymentItem,
  alert: AlertItem,
  payment: PaymentItem,
  contact: ContactItem,
  product: ProductItem,
  video: VideoItem,
  rows: RowsItem,
  resource: ResourceItem,
};

/** Kinds that are looked at stand side by side; the others are rows. */
const pictured: ReadonlySet<Kind> = new Set<Kind>(['design', 'product', 'video']);

/** Neighbours of one kind share a layout. */
function groups(items: ServiceItem[]): ServiceItem[][] {
  const result: ServiceItem[][] = [];
  for (const item of items) {
    const last = result.at(-1);
    if (last?.[0]?.kind === item.kind) last.push(item);
    else result.push([item]);
  }
  return result;
}

function Group({ items, detail }: { items: ServiceItem[]; detail: boolean }) {
  const kind = items[0]?.kind;
  if (!kind) return null;
  if (kind === 'media') return <MediaItems items={items} detail={detail} />;
  const Item = drawings[kind];
  if (detail) return items.map((item) => <Item key={kind} item={item} detail />);
  return (
    <ul
      className={
        pictured.has(kind)
          ? 'grid grid-cols-2 gap-x-3 gap-y-4 p-4 pt-2.5'
          : kind === 'rows'
            ? 'flex flex-col'
            : 'flex flex-col p-1.5'
      }
    >
      {items.map((item, index) => (
        <li key={itemKey(item, index)} className="min-w-0">
          <Item item={item} detail={false} />
        </li>
      ))}
    </ul>
  );
}

export interface ServiceItemsProps {
  items: ServiceItem[];
  /** The card has one item, and all of its room. */
  detail: boolean;
}

export function ServiceItems({ items, detail }: ServiceItemsProps) {
  return groups(items).map((group, index) => <Group key={index} items={group} detail={detail} />);
}
