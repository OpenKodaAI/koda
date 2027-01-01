import { ArrowDown, ArrowUp, Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Task } from '@/domain';
import { Checkbox, IconButton, Input, Menu, MenuItem } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export type Subtask = Task['subtasks'][number];

export interface SubtaskRowProps {
  subtask: Subtask;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggle: () => void;
  /** Answers whether the name was saved; a refused one stays in the field. */
  onRename: (title: string) => Promise<boolean>;
  onMove: (step: -1 | 1) => void;
  onRemove: () => void;
}

const icon = { strokeWidth: 1.75 } as const;

/** One checklist line: tick, rename in place, reorder and remove from its menu. */
export function SubtaskRow(props: SubtaskRowProps) {
  const { subtask, canMoveUp, canMoveDown, onToggle, onRename, onMove, onRemove } = props;
  const { t } = useTranslation('tasks');
  const [draft, setDraft] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);

  // Enter saves and then the field loses the focus, which saves as well: one of them is enough.
  const save = async () => {
    if (saving) return;
    const title = draft?.trim();
    if (!title || title === subtask.title) return setDraft(null);
    setSaving(true);
    const done = await onRename(title);
    setSaving(false);
    if (done) setDraft(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void save();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      setDraft(null);
    }
  };

  return (
    <li className="group/subtask flex min-h-8 items-center gap-1 rounded-md px-1 hover:bg-hover">
      {draft === null ? (
        <Checkbox
          checked={subtask.done}
          onCheckedChange={onToggle}
          className="min-w-0 flex-1"
          label={
            <span className={cn(subtask.done && 'text-fg-muted line-through decoration-fg-faint')}>
              {subtask.title}
            </span>
          }
        />
      ) : (
        <Input
          autoFocus
          size="sm"
          value={draft}
          maxLength={200}
          readOnly={saving}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void save()}
          onKeyDown={onKeyDown}
          aria-label={t('subtasks.rename', { name: subtask.title })}
          containerClassName="flex-1"
        />
      )}
      <Menu
        align="end"
        trigger={
          <IconButton
            size="xs"
            label={t('subtasks.menu', { name: subtask.title })}
            className="opacity-0 group-focus-within/subtask:opacity-100 group-hover/subtask:opacity-100 data-[state=open]:opacity-100 touch:opacity-100"
          >
            <Ellipsis {...icon} />
          </IconButton>
        }
      >
        <MenuItem icon={<Pencil {...icon} />} onSelect={() => setDraft(subtask.title)}>
          {t('common:actions.rename')}
        </MenuItem>
        <MenuItem icon={<ArrowUp {...icon} />} disabled={!canMoveUp} onSelect={() => onMove(-1)}>
          {t('workflow.actions.moveUp')}
        </MenuItem>
        <MenuItem icon={<ArrowDown {...icon} />} disabled={!canMoveDown} onSelect={() => onMove(1)}>
          {t('workflow.actions.moveDown')}
        </MenuItem>
        <MenuItem tone="danger" icon={<Trash2 {...icon} />} onSelect={onRemove}>
          {t('common:actions.remove')}
        </MenuItem>
      </Menu>
    </li>
  );
}
