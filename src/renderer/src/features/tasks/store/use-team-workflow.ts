import type { TaskLabel, WorkflowRule, WorkflowState } from '@/domain';
import { useWorkflow } from '@/services';
import { statesOrBuiltin } from '../lib/meta';

const NO_LABELS: TaskLabel[] = [];
const NO_RULES: WorkflowRule[] = [];

/** The team's states in board order; one per kind until the workflow answers. */
export function useStates(): WorkflowState[] {
  return statesOrBuiltin(useWorkflow().data?.states ?? NO_STATES);
}
const NO_STATES: WorkflowState[] = [];

export function useLabels(): TaskLabel[] {
  return useWorkflow().data?.labels ?? NO_LABELS;
}

export function useRules(): WorkflowRule[] {
  return useWorkflow().data?.rules ?? NO_RULES;
}
