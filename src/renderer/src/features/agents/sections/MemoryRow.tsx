import { Bot, Pencil, Pin, Trash2, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MemoryEntry } from '@/domain';
import { Badge, IconButton, Timestamp, type BadgeTone } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

const kindTone: Record<MemoryEntry['kind'], BadgeTone> = {
  fact: 'info',
  preference: 'ai',
  project: 'neutral',
  feedback: 'warning',
};

export interface MemoryRowProps {
  entry: MemoryEntry;
  onTogglePin: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export function MemoryRow({ entry, onTogglePin, onEdit, onDelete }: MemoryRowProps) {
  const { t } = useTranslation('agents');
  const SourceIcon = entry.source === 'user' ? User : Bot;
  return (
    <li className="group flex gap-3 px-3 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          {entry.pinned ? (
            <Pin
              strokeWidth={1.75}
              className="size-3.5 shrink-0 fill-current text-fg-secondary"
              aria-label={t('memory.pinned')}
            />
          ) : null}
          <span className="truncate text-sm font-medium">{entry.title}</span>
          <Badge size="sm" tone={kindTone[entry.kind]}>
            {t(`memory.kinds.${entry.kind}`)}
          </Badge>
        </div>
        <p className="line-clamp-2 text-sm text-fg-muted">{entry.content}</p>
        <div className="flex items-center gap-2 text-xs text-fg-muted">
          <SourceIcon strokeWidth={1.75} className="size-3" />
          <span>{t(`memory.source.${entry.source}`)}</span>
          <span aria-hidden>·</span>
          <Timestamp date={entry.updatedAt} />
        </div>
      </div>
      <div className="flex shrink-0 items-start gap-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100">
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
