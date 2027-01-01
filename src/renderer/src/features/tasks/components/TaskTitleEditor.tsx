import type { KeyboardEvent } from 'react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TaskView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useTextEdit } from './use-text-edit';

export interface TaskTitleEditorProps {
  task: TaskView;
  className?: string;
}

const TITLE_MAX = 200;

/** Title that edits in place; Enter or blur saves, Esc reverts. */
export function TaskTitleEditor({ task, className }: TaskTitleEditorProps) {
  const { t } = useTranslation('tasks');
  const edit = useTextEdit(task, 'title');
  const reverted = useRef(false);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      reverted.current = true;
      edit.cancel();
      event.currentTarget.blur();
    }
  };

  return (
    <div className={cn('flex flex-col', className)}>
      <textarea
        aria-label={t('fields.title')}
        value={edit.draft ?? task.title}
        rows={1}
        maxLength={TITLE_MAX}
        onChange={(event) => edit.change(event.target.value.replace(/\n/g, ' '))}
        onBlur={() => {
          if (!reverted.current) void edit.save();
          reverted.current = false;
        }}
        onKeyDown={onKeyDown}
        className={cn(
          'field-sizing-content w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-lg leading-6 font-medium text-fg outline-none',
          'transition-colors duration-(--duration-fast) hover:bg-hover focus:bg-hover',
        )}
      />
      {edit.changed ? (
        <p role="alert" className="px-1.5 text-xs text-warning">
          {t('drawer.changedElsewhere', { value: task.title })}
        </p>
      ) : null}
    </div>
  );
}
