import { ArrowLeft, Download, Play } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent } from '@/domain';
import { Button, Dialog, Input, Tooltip } from '@/design-system/primitives';
import { UNASSIGNED } from '../lib/filters';
import { useTasksView } from '../store/view-store';
import { ImportTasks } from './ImportTasks';
import { MentionTextarea } from './MentionTextarea';
import { NewTaskProperties } from './NewTaskProperties';
import { TaskRuntime } from './TaskRuntime';
import { useNewTask } from './use-new-task';

export interface NewTaskDialogProps {
  agents: Agent[];
}

const formId = 'new-task-form';

/**
 * What needs to happen, in words (with `@` mentions). Who does it, how urgent it is and where it
 * starts are chosen already, in one line under the words. An issue can be brought in instead.
 */
export function NewTaskDialog({ agents }: NewTaskDialogProps) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const open = useTasksView((state) => state.newTaskOpen);
  const setOpen = useTasksView((state) => state.setNewTaskOpen);
  const [importing, setImporting] = useState(false);
  const task = useNewTask(agents);
  const { form, patch, busy, create } = task;
  const nobody = task.assignee === UNASSIGNED;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void create(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setImporting(false);
      }}
      title={t(importing ? 'import.title' : 'newTask.title')}
      busy={busy}
      closeLabel={t('common:actions.close')}
      footer={
        importing ? (
          <Button
            variant="ghost"
            className="mr-auto -ml-3"
            icon={<ArrowLeft strokeWidth={1.75} />}
            onClick={() => setImporting(false)}
          >
            {t('newTask.write')}
          </Button>
        ) : (
          <>
            <Button
              variant="ghost"
              className="mr-auto -ml-3"
              icon={<Download strokeWidth={1.75} />}
              onClick={() => setImporting(true)}
            >
              {t('newTask.import')}
            </Button>
            <Button variant="secondary" type="submit" form={formId} disabled={busy}>
              {t('newTask.create')}
            </Button>
            <Tooltip content={nobody ? t('newTask.startNeedsAgent') : null}>
              <Button
                variant="primary"
                icon={<Play strokeWidth={1.75} />}
                disabled={busy}
                aria-disabled={nobody}
                onClick={() => (nobody ? undefined : void create(true))}
              >
                {t('newTask.createAndStart')}
              </Button>
            </Tooltip>
          </>
        )
      }
    >
      {importing ? (
        <ImportTasks
          onOpenTask={(taskId) => {
            setOpen(false);
            setImporting(false);
            void navigate(`/tasks/${taskId}`);
          }}
        />
      ) : (
        <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Input
              autoFocus
              size="lg"
              aria-label={t('fields.title')}
              value={form.title}
              invalid={task.untitled}
              maxLength={200}
              onChange={(event) => patch({ title: event.target.value })}
              placeholder={t('newTask.titlePlaceholder')}
            />
            {task.untitled ? (
              <p role="alert" className="text-sm text-danger">
                {t('newTask.titleRequired')}
              </p>
            ) : null}
          </div>
          <MentionTextarea
            aria-label={t('fields.description')}
            value={form.description}
            onValueChange={(description) => patch({ description })}
            agents={agents}
            placeholder={t('newTask.descriptionPlaceholder')}
            autoGrow
            minRows={4}
            maxRows={10}
          />
          <NewTaskProperties task={task} agents={agents} />
          {task.assigned ? <TaskRuntime key={task.assigned.id} agent={task.assigned} /> : null}
        </form>
      )}
    </Dialog>
  );
}
