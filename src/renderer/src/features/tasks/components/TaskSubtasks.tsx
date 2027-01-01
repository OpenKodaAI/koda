import { Plus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Progress } from '@/design-system/primitives';
import type { InputOf, TaskView } from '@/services';
import { subtaskProgress } from '../lib/meta';
import { onTask } from '../store/task-commands';
import { SubtaskRow, type Subtask } from './SubtaskRow';

export interface TaskSubtasksProps {
  task: TaskView;
}

type SubtaskId = InputOf<'tasks.toggleSubtask'>['subtaskId'];

/** Checklist with a progress bar and an inline "add" row. */
export function TaskSubtasks({ task }: TaskSubtasksProps) {
  const { t } = useTranslation('tasks');
  const [draft, setDraft] = useState('');
  /** The one on its way: Enter pressed again does not add it twice. */
  const sending = useRef<string>(undefined);
  const progress = subtaskProgress(task);
  const { subtasks } = task;
  const show = (next: Subtask[]) =>
    ({ kind: 'patch', taskId: task.id, patch: { subtasks: next } }) as const;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const title = draft.trim();
    if (!title || title === sending.current) return;
    sending.current = title;
    const added = await onTask(task.id, 'tasks.addSubtask', { title });
    if (sending.current === title) sending.current = undefined;
    // Refused: the text stays in the field.
    if (added) setDraft((now) => (now.trim() === title ? '' : now));
  };
  const toggle = ({ id }: Subtask) =>
    void onTask(
      task.id,
      'tasks.toggleSubtask',
      { subtaskId: id as SubtaskId },
      show(subtasks.map((item) => (item.id === id ? { ...item, done: !item.done } : item))),
    );
  const move = (index: number, step: -1 | 1) => {
    const others = subtasks.filter((_, at) => at !== index);
    const moved = subtasks[index]!;
    const before = others[index + step];
    void onTask(
      task.id,
      'tasks.reorderSubtask',
      { subtaskId: moved.id as SubtaskId, beforeId: (before?.id ?? null) as SubtaskId | null },
      show([...others.slice(0, index + step), moved, ...others.slice(index + step)]),
    );
  };

  return (
    <div className="flex flex-col gap-2">
      {progress.total > 0 ? (
        <div className="flex items-center gap-3">
          <Progress
            value={progress.done / progress.total}
            tone={progress.done === progress.total ? 'success' : 'accent'}
            size="sm"
            className="flex-1"
            aria-label={t('subtasks.progress', progress)}
          />
          <span className="text-xs text-fg-muted tabular">
            {progress.done}/{progress.total}
          </span>
        </div>
      ) : null}
      <ul className="flex flex-col">
        {subtasks.map((subtask, index) => (
          <SubtaskRow
            key={subtask.id}
            subtask={subtask}
            canMoveUp={index > 0}
            canMoveDown={index < subtasks.length - 1}
            onToggle={() => toggle(subtask)}
            onRename={async (title) =>
              (await onTask(task.id, 'tasks.renameSubtask', {
                subtaskId: subtask.id as SubtaskId,
                title,
              })) !== undefined
            }
            onMove={(step) => move(index, step)}
            onRemove={() =>
              void onTask(
                task.id,
                'tasks.removeSubtask',
                { subtaskId: subtask.id as SubtaskId },
                show(subtasks.filter((item) => item.id !== subtask.id)),
              )
            }
          />
        ))}
      </ul>
      <form onSubmit={(event) => void submit(event)} className="flex items-center gap-2 px-1">
        <Plus strokeWidth={1.75} className="size-4 text-fg-faint" aria-hidden />
        <input
          value={draft}
          maxLength={200}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t('subtasks.add')}
          aria-label={t('subtasks.add')}
          className="h-8 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-faint"
        />
      </form>
    </div>
  );
}
