import { useTranslation } from 'react-i18next';
import type { Agent, TaskPush, WorkflowState } from '@/domain';
import { legacyEntityId } from '@/services';
import { useDates } from '@/shared/preferences';
import { useStateName } from '../../lib/use-state-name';

/** Fields a person can reword before they are sent. */
export const isText = (field: TaskPush['field']) =>
  field === 'title' || field === 'description' || field === 'comment';

/** A waiting value as the other tracker will get it. Text is never shortened or formatted. */
export function usePushValue(
  states: WorkflowState[],
  agents: Map<string, Agent>,
): (push: TaskPush) => string {
  const { t } = useTranslation('tasks');
  const dates = useDates();
  const nameOf = useStateName();
  return ({ field, value }) => {
    if (isText(field)) return value;
    if (value === '') return t('sync.empty');
    if (field === 'state') {
      const state = states.find((item) => item.id === value);
      return state ? nameOf(state) : value;
    }
    if (field === 'priority') return t(`priority.${value}`, { defaultValue: value });
    if (field === 'assignee') return agents.get(legacyEntityId(value))?.name ?? value;
    if (field === 'due') {
      const day = new Date(value);
      if (Number.isNaN(day.getTime())) return value;
      return dates.date(day);
    }
    return value;
  };
}
