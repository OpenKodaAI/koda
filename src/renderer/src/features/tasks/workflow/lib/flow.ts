import type { WorkflowRule, WorkflowTrigger } from '@/domain';
import { triggerGroups } from '../../lib/workflow';

const triggerOrder: WorkflowTrigger[] = triggerGroups.flatMap((group) => group.triggers);

/** The triggers that move a task into each state, in the order they usually happen. */
export function triggersByState(rules: WorkflowRule[]): Record<string, WorkflowTrigger[]> {
  const result: Record<string, WorkflowTrigger[]> = {};
  for (const trigger of triggerOrder) {
    const stateId = rules.find((rule) => rule.trigger === trigger)?.stateId;
    if (!stateId) continue;
    (result[stateId] ??= []).push(trigger);
  }
  return result;
}
