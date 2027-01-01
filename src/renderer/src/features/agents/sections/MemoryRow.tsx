import { Pencil, Pin, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MemoryEntry } from '@/domain';
import { IconButton, Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface MemoryRowProps {
  entry: MemoryEntry;
  onTogglePin: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export function MemoryRow({ entry, onTogglePin, onEdit, onDelete }: MemoryRowProps) {
  const { t } = useTranslation('agents');
  return (
    <li className="group -mx-3 flex gap-3 rounded-xl px-3 py-2.5 transition-colors duration-(--duration-fast) hover:bg-hover">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base">{entry.title}</span>
          {entry.pinned ? (
            <Pin
              strokeWidth={1.75}
              className="size-3.5 shrink-0 fill-current text-fg-muted"
              aria-label={t('memory.pinned')}
            />
          ) : null}
        </div>
        <p className="line-clamp-2 text-sm text-fg-secondary">{entry.content}</p>
        <p className="pt-0.5 text-sm text-fg-muted">
          {t(`memory.kinds.${entry.kind}`)} · {t(`memory.source.${entry.source}`)} ·{' '}
          <Timestamp date={entry.updatedAt} />
        </p>
      </div>
      <div className="flex shrink-0 items-start gap-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100">
        <IconButton
          size="sm"
          label={entry.pinned ? t('memory.unpin') : t('memory.pin')}
          active={entry.pinned}
          onClick={onTogglePin}
        >
          <Pin strokeWidth={1.75} className={cn(entry.pinned && 'fill-current')} />
        </IconButton>
        <IconButton size="sm" label={t('common:actions.edit')} onClick={onEdit}>
          <Pencil strokeWidth={1.75} />
        </IconButton>
        <IconButton size="sm" label={t('common:actions.delete')} onClick={onDelete}>
          <Trash2 strokeWidth={1.75} />
        </IconButton>
      </div>
    </li>
  );
}
