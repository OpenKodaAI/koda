import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ScrollArea } from '@/design-system/primitives';
import { ListEnd } from '@/features/tasks';
import type { Agent } from '@/domain';
import type { PagedQueryResult } from '@/services';
import { cn } from '@/shared/lib/cn';
import { groupRows, type InboxEntry } from '../lib/inbox-view';
import { InboxRow } from './InboxRow';

export interface InboxListProps {
  items: InboxEntry[];
  list: PagedQueryResult<unknown>;
  agents: Map<string, Agent>;
  selectedId?: string;
  onSelect: (item: InboxEntry) => void;
  onToggleRead: (item: InboxEntry) => void;
  onSnooze: (item: InboxEntry) => void;
  onOpen: (item: InboxEntry) => void;
  /** Takes what is under "Earlier" out of the inbox. */
  onClear: () => void;
}

/** Scrolling list of rows under short headings: what needs you, what failed, news, earlier. */
export function InboxList({
  items,
  list,
  agents,
  selectedId,
  onSelect,
  onToggleRead,
  onSnooze,
  onOpen,
  onClear,
}: InboxListProps) {
  const { t } = useTranslation('inbox');
  const headingId = useId();
  const groups = groupRows(items);
  const row = (item: InboxEntry) => (
    <InboxRow
      key={item.id}
      item={item}
      agent={item.agentId ? agents.get(item.agentId) : undefined}
      selected={item.id === selectedId}
      onSelect={() => onSelect(item)}
      onToggleRead={() => onToggleRead(item)}
      onSnooze={() => onSnooze(item)}
      onOpen={() => onOpen(item)}
    />
  );
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col p-2">
        {groups.map((group, index) => (
          <section key={`${group.id}-${index}`} aria-labelledby={`${headingId}-${index}`}>
            <div
              className={cn(
                'flex items-end justify-between gap-2 px-2.5 pb-1',
                index === 0 ? 'pt-1' : 'pt-4',
              )}
            >
              <h2 id={`${headingId}-${index}`} className="text-2xs font-medium text-fg-muted">
                {t(`groups.${group.id}`)}
              </h2>
              {group.id === 'earlier' ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="-my-1.5"
                  aria-label={t('clear.label')}
                  onClick={onClear}
                >
                  {t('clear.action')}
                </Button>
              ) : null}
            </div>
            <ul aria-labelledby={`${headingId}-${index}`} className="flex flex-col">
              {group.rows.map(row)}
            </ul>
          </section>
        ))}
        <ListEnd lists={[list]} />
      </div>
    </ScrollArea>
  );
}
