import type { ListItem } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { BlockActionButton } from '../shared/BlockActionButton';
import { BlockVisualView } from '../shared/BlockVisualView';
import { TaskCheck } from '../text/TaskCheck';

export interface ListRowProps {
  item: ListItem;
}

/** One list row: mark or visual, title over one secondary line, meta, action on the right. */
export function ListRow({ item }: ListRowProps) {
  const { checked } = item;
  return (
    <li className="flex min-h-12 items-center gap-3 rounded-lg px-2.5 py-1.5 transition-colors duration-(--duration-fast) hover:bg-hover">
      {checked !== undefined ? (
        <span className="relative mx-1 h-6 w-4 shrink-0">
          <TaskCheck checked={checked} />
        </span>
      ) : item.visual ? (
        <BlockVisualView visual={item.visual} size={32} />
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate text-sm font-medium',
            checked ? 'text-fg-muted line-through' : 'text-fg',
          )}
        >
          {item.title}
        </span>
        {item.secondary ? (
          <span className="truncate text-xs text-fg-secondary">{item.secondary}</span>
        ) : null}
      </span>
      {item.meta ? (
        <span className="shrink-0 text-xs text-fg-muted tabular">{item.meta}</span>
      ) : null}
      {item.action ? <BlockActionButton action={item.action} context={item.title} /> : null}
    </li>
  );
}
