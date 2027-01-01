import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TaskLabel } from '@/domain';
import { IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { hueColor } from '../../components/StateGlyph';
import { TaskCount } from '../components/TaskCount';

export interface LabelRowProps {
  label: TaskLabel;
  count: number;
  onEdit: () => void;
  onDelete: () => void;
}

/** One label: colour dot, name, description, task count and a `⋯` menu. */
export function LabelRow({ label, count, onEdit, onDelete }: LabelRowProps) {
  const { t } = useTranslation('tasks');
  return (
    <div
      onDoubleClick={onEdit}
      className="-mx-3 flex min-h-11 items-center gap-3 rounded-xl pr-1.5 pl-3 transition-colors duration-(--duration-fast) hover:bg-hover"
    >
      <span
        aria-hidden
        style={{ backgroundColor: hueColor(label.hue) }}
        className="size-2.5 shrink-0 rounded-full"
      />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="shrink-0 text-base text-fg">{label.name}</span>
        {label.description ? (
          <span className="min-w-0 truncate text-sm text-fg-muted">{label.description}</span>
        ) : null}
      </div>
      <TaskCount count={count} />
      <Menu
        align="end"
        trigger={
          <IconButton
            label={t('workflow.actions.options', { name: label.name })}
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
        <MenuSeparator />
        <MenuItem icon={<Trash2 strokeWidth={1.75} />} tone="danger" onSelect={onDelete}>
          {t('workflow.actions.delete')}
        </MenuItem>
      </Menu>
    </div>
  );
}
