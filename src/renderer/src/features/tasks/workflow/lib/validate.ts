import type { TaskLabel, WorkflowState } from '@/domain';
import { normalizeLabel, validStateName } from '../../lib/workflow';

export type NameError = 'empty' | 'taken';
export type NameCheck =
  { name: string; error?: undefined } | { name?: undefined; error: NameError };

/** A state name ready to save, or why it cannot be saved. */
export function checkStateName(
  states: WorkflowState[],
  name: string,
  displayName: (state: WorkflowState) => string,
  exceptId?: string,
): NameCheck {
  if (!name.trim()) return { error: 'empty' };
  const clean = validStateName(states, name, displayName, exceptId);
  return clean ? { name: clean } : { error: 'taken' };
}

/** A label name in its normal form (`needs review` → `needs-review`), or why it cannot be saved. */
export function checkLabelName(labels: TaskLabel[], name: string, exceptId?: string): NameCheck {
  const clean = normalizeLabel(name);
  if (!clean) return { error: 'empty' };
  const taken = labels.some((label) => label.id !== exceptId && label.name === clean);
  return taken ? { error: 'taken' } : { name: clean };
}
