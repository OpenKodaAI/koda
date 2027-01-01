import { Pencil } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Button, IconButton } from '@/design-system/primitives';
import type { TaskView } from '@/services';
import { DrawerSection } from './DrawerSection';
import { MentionTextarea } from './MentionTextarea';
import { TaskDescription } from './TaskDescription';
import { useTextEdit } from './use-text-edit';

export interface TaskDescriptionSectionProps {
  task: TaskView;
  agents: Agent[];
}

const DESCRIPTION_MAX = 50_000;

/** Description with an edit mode (markdown, `@` mentions); ⌘↵ saves, Esc cancels. */
export function TaskDescriptionSection({ task, agents }: TaskDescriptionSectionProps) {
  const { t } = useTranslation('tasks');
  const edit = useTextEdit(task, 'description');
  const { draft } = edit;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void edit.save();
    }
  };

  return (
    <DrawerSection
      title={t('fields.description')}
      actions={
        draft === null ? (
          <IconButton
            label={t('drawer.editDescription')}
            size="xs"
            onClick={edit.begin}
            className="opacity-0 group-focus-within/section:opacity-100 group-hover/section:opacity-100 touch:opacity-100"
          >
            <Pencil strokeWidth={1.75} />
          </IconButton>
        ) : null
      }
    >
      {draft === null ? (
        <TaskDescription markdown={task.description} agents={agents} />
      ) : (
        <div className="flex flex-col gap-2">
          <MentionTextarea
            autoFocus
            value={draft}
            onValueChange={edit.change}
            agents={agents}
            onKeyDown={onKeyDown}
            onEscape={edit.cancel}
            maxLength={DESCRIPTION_MAX}
            aria-label={t('fields.description')}
            placeholder={t('newTask.descriptionPlaceholder')}
            minRows={4}
            maxRows={16}
          />
          {edit.changed ? (
            <div role="alert" className="flex flex-col gap-1 text-xs text-warning">
              {t('drawer.changedElsewhere', { value: '' })}
              <p className="max-h-32 overflow-y-auto rounded-md bg-inset px-2 py-1.5 break-words whitespace-pre-wrap text-fg-secondary">
                {task.description}
              </p>
            </div>
          ) : null}
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={edit.cancel}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={edit.saving}
              onClick={() => void edit.save()}
            >
              {t('common:actions.save')}
            </Button>
          </div>
        </div>
      )}
    </DrawerSection>
  );
}
