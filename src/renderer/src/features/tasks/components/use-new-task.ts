import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent, TaskPriority } from '@/domain';
import { toast } from '@/design-system/primitives';
import { coreAssignee, runCommand, useLeadAgent, type TaskCreateInput } from '@/services';
import { UNASSIGNED } from '../lib/filters';
import { closedCategories, defaultState } from '../lib/workflow';
import { useStates } from '../store/use-team-workflow';
import { useTasksView } from '../store/view-store';
import { taskProject } from './TaskPlace';

/** The lead of the team chooses who takes the task. */
export const AUTO = 'auto';

export interface NewTaskForm {
  title: string;
  description: string;
  /** Unset: the lead decides, or nobody when the team has none. */
  assignee?: string;
  priority: TaskPriority;
  labels: string[];
  project: string;
  /** Unset: the state of the column it was added from. */
  stateId?: string;
}

const empty: NewTaskForm = {
  title: '',
  description: '',
  priority: 'medium',
  labels: [],
  project: '',
};

/** What the dialog of a new task holds, with what is chosen for the user, and how it is created. */
export function useNewTask(agents: Agent[]) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const lead = useLeadAgent();
  const states = useStates();
  const columnStateId = useTasksView((state) => state.newTaskStateId);
  const setOpen = useTasksView((state) => state.setNewTaskOpen);
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);

  const { assignee: picked } = form;
  const assignee = picked && (picked !== AUTO || lead) ? picked : lead ? AUTO : UNASSIGNED;
  // A closed column adds no closed task: it starts as Planned.
  const column = states.find((state) => state.id === columnStateId);
  const initial =
    column && !closedCategories.has(column.category) ? column : defaultState(states, 'planned');
  const state = states.find((item) => item.id === form.stateId) ?? initial;
  const title = form.title.trim();

  const create = async (start: boolean) => {
    if (!title) {
      setTouched(true);
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const task = await runCommand('tasks.create', {
        title,
        description: form.description.trim(),
        priority: form.priority,
        labels: form.labels,
        ...(assignee === UNASSIGNED
          ? {}
          : { assigneeAgentId: coreAssignee(assignee === AUTO ? 'lead' : assignee) }),
        // A run that starts moves the task by the team's own rule (L17 §5.3).
        stateId: state.id as NonNullable<TaskCreateInput['stateId']>,
        ...taskProject(form.project),
        ...(start ? { start } : {}),
      });
      toast({
        title: t('toast.created', { key: task.key }),
        description: task.title,
        tone: 'success',
        action: { label: t('common:actions.open'), onClick: () => navigate(`/tasks/${task.id}`) },
      });
      setOpen(false);
      setForm(empty);
      setTouched(false);
    } catch {
      // The data layer said why. What was written stays in the form.
    } finally {
      setBusy(false);
    }
  };

  return {
    form,
    patch: (changes: Partial<NewTaskForm>) => setForm((current) => ({ ...current, ...changes })),
    lead,
    assignee,
    /** The agent that takes it, when one was named. */
    assigned: agents.find((agent) => agent.id === assignee),
    state,
    busy,
    untitled: touched && !title,
    create,
  };
}

export type NewTask = ReturnType<typeof useNewTask>;
