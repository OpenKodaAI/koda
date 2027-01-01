import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowState } from '@/domain';

/**
 * Display name of a workflow state: the name the team gave it, or the translated name of a
 * built-in state (`tasks:status.<id>`).
 */
export function useStateName(): (state: Pick<WorkflowState, 'id' | 'name'>) => string {
  const { t } = useTranslation('tasks');
  return useCallback(
    (state) => state.name ?? t(`status.${state.id}`, { defaultValue: state.id }),
    [t],
  );
}
