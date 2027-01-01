import type { Task, TaskStatus, WorkflowState } from '@/domain';
import { stateIdOf, statesOrBuiltin } from './meta';
import { orderedStates } from './workflow';

export interface BoardColumnSpec {
  state: WorkflowState;
  /** Drawn as a slim strip (still a drop target): collapsed by the user or by default. */
  slim: boolean;
  /** Cards loaded, or the total when only that is known. */
  count: number;
}

/** Kinds whose first column always shows at full width, even when empty. */
const mainFlow: ReadonlySet<TaskStatus> = new Set(['planned', 'in-progress', 'in-review', 'done']);

/**
 * Columns of the board, one per state in workflow order. `needs-you` shows only when it has
 * cards; closed-for-good states (`cancelled` kind) only with "Show closed". The backlog and empty
 * custom states start as slim strips so the board stays calm; `collapsed` holds the user's choice
 * per state id and wins over the default. `totals` counts the tasks that are not loaded (hidden closed
 * ones), so their column does not look empty.
 */
export function boardColumns(
  states: WorkflowState[],
  tasks: Task[],
  showClosed: boolean,
  collapsed: Record<string, boolean> = {},
  totals: Partial<Record<string, number>> = {},
): BoardColumnSpec[] {
  const list = orderedStates(statesOrBuiltin(states));
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const id = stateIdOf(task, list);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const firstOfKind = new Set(
    [...new Set(list.map((state) => state.category))].map(
      (category) => list.find((state) => state.category === category)!.id,
    ),
  );
  return list
    .filter((state) => {
      if (state.category === 'needs-you') return (counts.get(state.id) ?? 0) > 0;
      if (state.category === 'cancelled') return showClosed;
      return true;
    })
    .map((state) => {
      const count = counts.get(state.id) ?? totals[state.id] ?? 0;
      const quiet =
        state.category === 'backlog' ||
        (count === 0 && !(mainFlow.has(state.category) && firstOfKind.has(state.id)));
      return { state, count, slim: collapsed[state.id] ?? quiet };
    });
}
