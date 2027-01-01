import { Play } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent, TaskPriority } from '@/domain';
import {
  Button,
  Combobox,
  Dialog,
  Field,
  Input,
  SegmentedControl,
  Select,
  toast,
  Tooltip,
} from '@/design-system/primitives';
import { coreAssignee, runCommand, useLeadAgent, type TaskCreateInput } from '@/services';
import { roleLabel } from '@/shared/lib/role-label';
import { UNASSIGNED } from '../lib/filters';
import { priorities } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { closedCategories, defaultState } from '../lib/workflow';
import { useStates } from '../store/use-team-workflow';
import { useTasksView } from '../store/view-store';
import { AssigneeAvatar } from './AssigneeAvatar';
import { asOption } from './assignee-option';
import { ImportTasks } from './ImportTasks';
import { LabelPicker } from './LabelPicker';
import { LabelTags } from './LabelTags';
import { MentionTextarea } from './MentionTextarea';
import { PriorityIcon } from './PriorityIcon';
import { PropertyButton } from './PropertyButton';
import { StateGlyph } from './StateGlyph';
import { TaskPlace, taskProject } from './TaskPlace';
import { TaskRuntime } from './TaskRuntime';
import { StatePicker } from './StatePicker';

export interface NewTaskDialogProps {
  agents: Agent[];
}

const AUTO = 'auto';
const formId = 'new-task-form';

/**
 * Title, description (with `@` mentions), assignee ("Let the lead decide", with a lead), priority, status and
 * labels → Create / Create and start.
 */
export function NewTaskDialog({ agents }: NewTaskDialogProps) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const open = useTasksView((state) => state.newTaskOpen);
  const columnStateId = useTasksView((state) => state.newTaskStateId);
  const states = useStates();
  const nameOf = useStateName();
  const setOpen = useTasksView((state) => state.setNewTaskOpen);
  const lead = useLeadAgent();

  const [mode, setMode] = useState<'write' | 'import'>('write');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  // Unset: the lead decides, or nobody when the team has none.
  const [picked, setAssignee] = useState<string>();
  const assignee = picked && (picked !== AUTO || lead) ? picked : lead ? AUTO : UNASSIGNED;
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [labels, setLabels] = useState<string[]>([]);
  const [project, setProject] = useState('');
  const [touched, setTouched] = useState(false);
  // The column's state until someone picks another one; closed states start as Planned.
  const [pickedState, setPickedState] = useState<string | null>(null);
  const column = states.find((state) => state.id === columnStateId);
  const initial =
    column && !closedCategories.has(column.category) ? column : defaultState(states, 'planned');
  const assigned = agents.find((agent) => agent.id === assignee);
  const chosen = states.find((state) => state.id === pickedState) ?? initial;

  const reset = () => {
    setTitle('');
    setDescription('');
    setAssignee(undefined);
    setPriority('medium');
    setLabels([]);
    setProject('');
    setTouched(false);
    setPickedState(null);
  };

  const create = async (start: boolean) => {
    if (!title.trim()) {
      setTouched(true);
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const task = await runCommand('tasks.create', {
        title: title.trim(),
        description: description.trim(),
        priority,
        labels,
        ...(assignee === UNASSIGNED
          ? {}
          : { assigneeAgentId: coreAssignee(assignee === AUTO ? 'lead' : assignee) }),
        // A run that starts moves the task by the team's own rule (L17 §5.3).
        stateId: chosen.id as NonNullable<TaskCreateInput['stateId']>,
        ...taskProject(project),
        ...(start ? { start } : {}),
      });
      toast({
        title: t('toast.created', { key: task.key }),
        description: task.title,
        tone: 'success',
        action: { label: t('common:actions.open'), onClick: () => navigate(`/tasks/${task.id}`) },
      });
      setOpen(false);
      reset();
    } catch {
      // The data layer said why. What was written stays in the form.
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void create(false);
  };

  const importing = mode === 'import';
  const openTask = (taskId: string) => {
    setOpen(false);
    void navigate(`/tasks/${taskId}`);
  };
  const invalid = touched && !title.trim();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => setOpen(next)}
      title={t('newTask.title')}
      description={t('newTask.description')}
      size="md"
      busy={busy}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {importing ? t('common:actions.close') : t('common:actions.cancel')}
          </Button>
          {importing ? null : (
            <>
              <Button variant="secondary" type="submit" form={formId} disabled={busy}>
                {t('newTask.create')}
              </Button>
              <Tooltip content={assignee === UNASSIGNED ? t('newTask.startNeedsAgent') : null}>
                <Button
                  variant="primary"
                  icon={<Play strokeWidth={1.75} />}
                  disabled={busy}
                  aria-disabled={assignee === UNASSIGNED}
                  onClick={() => (assignee === UNASSIGNED ? undefined : void create(true))}
                >
                  {t('newTask.createAndStart')}
                </Button>
              </Tooltip>
            </>
          )}
        </>
      }
    >
      <SegmentedControl
        size="sm"
        className="mb-4"
        aria-label={t('newTask.mode')}
        value={mode}
        onValueChange={setMode}
        options={[
          { value: 'write', label: t('newTask.write') },
          { value: 'import', label: t('newTask.import') },
        ]}
      />
      {importing ? <ImportTasks onOpenTask={openTask} /> : null}
      <form
        id={formId}
        onSubmit={submit}
        hidden={importing}
        className={importing ? 'hidden' : 'flex flex-col gap-4'}
      >
        <Field label={t('fields.title')} error={invalid ? t('newTask.titleRequired') : undefined}>
          <Input
            autoFocus
            value={title}
            invalid={invalid}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('newTask.titlePlaceholder')}
          />
        </Field>
        <Field label={t('fields.description')} optional optionalLabel={t('common:optional')}>
          <MentionTextarea
            value={description}
            onValueChange={setDescription}
            agents={agents}
            placeholder={t('newTask.descriptionPlaceholder')}
            autoGrow
            minRows={3}
            maxRows={8}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('fields.assignee')}>
            <Combobox
              value={assignee}
              onValueChange={setAssignee}
              searchPlaceholder={t('fields.searchAgents')}
              options={[
                ...(lead
                  ? [
                      {
                        value: AUTO,
                        label: t('newTask.letLead', { name: lead.name }),
                        description: t('newTask.letLeadHint', { name: lead.name }),
                        icon: <AssigneeAvatar {...asOption} agent={lead} size="md" />,
                        triggerIcon: <AssigneeAvatar {...asOption} agent={lead} size="sm" />,
                      },
                    ]
                  : []),
                ...agents.map((agent) => ({
                  value: agent.id,
                  label: agent.name,
                  description: roleLabel(agent.role),
                  icon: <AssigneeAvatar {...asOption} agent={agent} size="md" />,
                  triggerIcon: <AssigneeAvatar {...asOption} agent={agent} size="sm" />,
                })),
                {
                  value: UNASSIGNED,
                  label: t('unassigned'),
                  icon: <AssigneeAvatar {...asOption} agent={undefined} size="md" />,
                  triggerIcon: <AssigneeAvatar {...asOption} agent={undefined} size="sm" />,
                },
              ]}
            />
          </Field>
          <Field label={t('fields.priority')}>
            <Select
              value={priority}
              onValueChange={setPriority}
              options={priorities.map((value) => ({
                value,
                label: t(`priority.${value}`),
                icon: <PriorityIcon priority={value} />,
              }))}
            />
          </Field>
        </div>
        <TaskPlace value={project} onChange={setProject} />
        {assigned && <TaskRuntime key={assigned.id} agent={assigned} />}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('fields.status')}>
            <StatePicker
              value={chosen.id}
              onChange={setPickedState}
              trigger={
                <PropertyButton aria-label={`${t('fields.status')}: ${nameOf(chosen)}`}>
                  <StateGlyph state={chosen} />
                  <span className="truncate">{nameOf(chosen)}</span>
                </PropertyButton>
              }
            />
          </Field>
          <Field label={t('fields.labels')} optional optionalLabel={t('common:optional')}>
            <LabelPicker
              value={labels}
              onChange={setLabels}
              trigger={
                <PropertyButton
                  aria-label={`${t('fields.labels')}: ${labels.join(' ') || t('fields.addLabel')}`}
                >
                  {labels.length > 0 ? (
                    <LabelTags
                      labels={labels}
                      max={labels.length}
                      size="md"
                      className="flex-nowrap overflow-hidden"
                    />
                  ) : (
                    <span className="text-fg-faint">{t('fields.addLabel')}</span>
                  )}
                </PropertyButton>
              }
            />
          </Field>
        </div>
      </form>
    </Dialog>
  );
}
