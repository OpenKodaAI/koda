import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/shared/lib/cn';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { ListRow } from './ListRow';

/** Rows shown before "Show N more" when the block sets no limit. */
export const LIST_LIMIT = 5;

export interface ListBlockProps {
  block: BlockOf<'list'>;
}

/**
 * Rows of things (files, people, tasks, places): a visual, title, one secondary line, meta and an
 * action. Rows with `checked` get a mark: the list says how things stood when the agent wrote it, so
 * it takes no ticks (R5581). Long lists fold after `limit` rows.
 */
export function ListBlock({ block }: ListBlockProps) {
  const { t } = useBlocksT();
  const [all, setAll] = useState(false);
  const limit = block.limit ?? LIST_LIMIT;
  const hidden = block.items.length - limit;
  const items = all || hidden <= 1 ? block.items : block.items.slice(0, limit);
  const tasks = block.items.filter((item) => item.checked !== undefined);
  const done = tasks.filter((item) => item.checked).length;

  return (
    <BlockCard narrow>
      {block.title ? (
        <BlockCardHeader
          title={block.title}
          meta={
            tasks.length > 0
              ? t('list.progress', { done, total: tasks.length })
              : t('list.count', { count: block.items.length })
          }
        />
      ) : null}
      <ul className={cn('flex flex-col p-1.5', block.title && 'pt-1')}>
        {items.map((item) => (
          <ListRow key={item.id} item={item} />
        ))}
      </ul>
      {hidden > 1 ? (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((value) => !value)}
          className="mx-1.5 mb-1.5 flex h-8 w-[calc(100%-0.75rem)] items-center justify-center gap-1 rounded-md text-xs font-medium text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          {all ? t('list.showLess') : t('list.showMore', { count: hidden })}
          <ChevronDown
            strokeWidth={1.75}
            aria-hidden
            className={cn(
              'size-3.5 transition-transform duration-(--duration-base)',
              all && 'rotate-180',
            )}
          />
        </button>
      ) : null}
    </BlockCard>
  );
}
