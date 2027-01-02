import { cn } from '@/shared/lib/cn';
import { linkTarget } from '../../links/link-target';
import { isGone, useServiceCard, type ServiceItemProps } from '../service-card';

export interface ItemTitleProps extends ServiceItemProps {
  /** `quiet`: another line of the item is its name, as the sender of a mail. */
  quiet?: boolean;
  lines?: 1 | 2;
}

/** The name of an item, which opens it at the service. */
export function ItemTitle({ item, detail, quiet = false, lines = 1 }: ItemTitleProps) {
  const gone = isGone(useServiceCard(), item);
  const style = cn(
    'block min-w-0 rounded-xs',
    detail ? 'text-base break-words' : cn('text-sm', lines === 2 ? 'line-clamp-2' : 'truncate'),
    quiet ? 'text-fg-secondary' : 'font-medium text-fg',
    gone && 'text-fg-muted line-through',
  );
  if (gone || !item.url) return <span className={style}>{item.title}</span>;
  return (
    <a {...linkTarget(item.url)} className={cn(style, 'hover:underline')}>
      {item.title}
    </a>
  );
}
