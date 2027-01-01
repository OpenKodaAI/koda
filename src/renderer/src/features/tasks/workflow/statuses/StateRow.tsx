import { ArrowDown, ArrowUp, Ellipsis, GripVertical, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WorkflowState } from '@/domain';
import { IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { StateGlyph } from '../../components/StateGlyph';
import { TaskCount } from '../components/TaskCount';
import type { StateDrag } from './use-state-drag';

export interface StateRowProps {
  state: WorkflowState;
  name: string;
  /** Translated description for built-in states that have none of their own. */
  description?: string;
  count: number;
  /** Fixed states (needs you) have no handle and no menu. */
  fixed?: boolean;
  canRemove?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  dragging?: boolean;
  offset?: number;
  handle?: ReturnType<StateDrag['handleProps']>;
  onEdit?: () => void;
  onMove?: (step: -1 | 1) => void;
  onDelete?: () => void;
}

/** One state: handle, glyph, name, description, task count and a `⋯` menu. */
export function StateRow({
  state,
  name,
  description,
  count,
  fixed = false,
  canRemove = false,
  canMoveUp = false,
  canMoveDown = false,
  dragging = false,
  offset = 0,
  handle,
  onEdit,
  onMove,
  onDelete,
}: StateRowProps) {
  const { t } = useTranslation('tasks');
  const text = state.description ?? description;

  return (
    <div
      onDoubleClick={fixed ? undefined : onEdit}
      style={dragging ? { transform: `translateY(${offset}px)` } : undefined}
      className={cn(
        'group relative flex min-h-11 items-center gap-3 rounded-xl pr-1.5 pl-3 transition-colors duration-(--duration-fast) hover:bg-hover',
        dragging && 'z-10 bg-raised shadow-md',
      )}
    >
      {fixed ? null : (
        <button
          type="button"
          aria-label={t('workflow.actions.reorder', { name })}
          aria-keyshortcuts="ArrowUp ArrowDown"
          {...handle}
          className={cn(
            // Hangs in the gutter left of the card so every glyph lines up.
            'absolute top-1/2 -left-6 flex h-7 w-5 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-sm text-fg-muted',
            'opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100',
            dragging && 'cursor-grabbing opacity-100',
          )}
        >
          <GripVertical strokeWidth={1.75} aria-hidden className="size-3.5" />
        </button>
      )}
      <StateGlyph state={state} />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="shrink-0 text-base text-fg">{name}</span>
        {text ? <span className="min-w-0 truncate text-sm text-fg-muted">{text}</span> : null}
      </div>
      <TaskCount count={count} />
      {/* Keeps the count in the same column as rows that have a menu. */}
      {fixed ? <span aria-hidden className="w-7 shrink-0" /> : null}
      {fixed ? null : (
        <Menu
          align="end"
          trigger={
            <IconButton
              label={t('workflow.actions.options', { name })}
              size="sm"
              data-row-menu=""
              className="text-fg-muted"
            >
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          <MenuItem icon={<Pencil strokeWidth={1.75} />} onSelect={onEdit}>
            {t('workflow.actions.edit')}
          </MenuItem>
          <MenuItem
            icon={<ArrowUp strokeWidth={1.75} />}
            disabled={!canMoveUp}
            onSelect={() => onMove?.(-1)}
          >
            {t('workflow.actions.moveUp')}
          </MenuItem>
          <MenuItem
            icon={<ArrowDown strokeWidth={1.75} />}
            disabled={!canMoveDown}
            onSelect={() => onMove?.(1)}
          >
            {t('workflow.actions.moveDown')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 strokeWidth={1.75} />}
            tone="danger"
            disabled={!canRemove}
            onSelect={onDelete}
          >
            {t('workflow.actions.delete')}
          </MenuItem>
          {canRemove ? null : (
            <p className="max-w-52 px-2 pt-0.5 pb-1.5 text-xs text-fg-muted">
              {t('workflow.statuses.lastOfKind')}
            </p>
          )}
        </Menu>
      )}
    </div>
  );
}
