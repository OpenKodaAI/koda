import { Minus, Plus, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FileChange } from '@/domain';
import { IconButton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { splitPath } from '../lib/file-tree';
import { DiffStat } from '../shared/DiffStat';
import { FileIcon } from '../shared/FileIcon';
import { FileStatusLetter } from '../shared/FileStatusLetter';

export interface FileRowProps {
  change: FileChange;
  selected: boolean;
  onSelect: () => void;
  onToggleStage?: () => void;
  onDiscard?: () => void;
  /** Tree mode hides the directory and indents instead. */
  depth?: number;
}

/** A changed file: icon, name, dimmed folder, +/−, status letter; stage and discard on hover. */
export function FileRow({
  change,
  selected,
  onSelect,
  onToggleStage,
  onDiscard,
  depth,
}: FileRowProps) {
  const { t } = useTranslation('code');
  const { name, dir } = splitPath(change.path);
  return (
    <div
      data-selected={selected || undefined}
      className={cn(
        'group relative flex h-7 items-center gap-2 rounded-md pr-1.5 text-sm transition-colors duration-(--duration-fast)',
        selected ? 'bg-selected text-fg' : 'text-fg-secondary hover:bg-hover',
      )}
      style={{ paddingLeft: depth === undefined ? 8 : 8 + depth * 12 }}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected || undefined}
        title={change.path}
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none before:absolute before:inset-0 before:rounded-md focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring"
      >
        <FileIcon path={change.path} />
        <span className={cn('shrink-0 truncate', change.status === 'deleted' && 'line-through')}>
          {name}
        </span>
        {depth === undefined && dir ? (
          <span
            className={cn(
              'min-w-0 truncate text-xs',
              selected ? 'text-fg-secondary' : 'text-fg-muted',
            )}
          >
            {dir}
          </span>
        ) : null}
      </button>
      <span className="relative z-10 hidden items-center group-focus-within:flex group-hover:flex touch:flex">
        {onDiscard ? (
          <IconButton size="sm" label={t('changes.discard')} onClick={onDiscard}>
            <Undo2 strokeWidth={1.75} />
          </IconButton>
        ) : null}
        {onToggleStage ? (
          <IconButton
            size="sm"
            label={change.staged ? t('changes.unstage') : t('changes.stage')}
            onClick={onToggleStage}
          >
            {change.staged ? <Minus strokeWidth={1.75} /> : <Plus strokeWidth={1.75} />}
          </IconButton>
        ) : null}
      </span>
      <DiffStat
        added={change.added}
        removed={change.removed}
        className="group-focus-within:hidden group-hover:hidden"
      />
      <FileStatusLetter status={change.status} />
    </div>
  );
}
