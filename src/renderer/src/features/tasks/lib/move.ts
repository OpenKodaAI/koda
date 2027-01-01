import type { Task, WorkflowState } from '@/domain';
import { builtinStates, stateIdOf, statesOrBuiltin } from './meta';

/**
 * Moves a task into the state `stateId`, placing it right before `beforeId` (a task in that
 * state), or at the end of the state's column when `beforeId` is null. The array order is the
 * board order, so filtered views can pass a neighbour they can see and the move still lands
 * correctly. The moved task gets both `stateId` and `status` (the state's kind).
 *
 * Returns the same array when nothing changes or the state is unknown.
 */
export function moveTask(
  tasks: Task[],
  id: string,
  stateId: string,
  beforeId: string | null,
  patch: Partial<Task> = {},
  states: WorkflowState[] = builtinStates,
): Task[] {
  const list = statesOrBuiltin(states);
  const target = list.find((state) => state.id === stateId);
  const from = tasks.findIndex((task) => task.id === id);
  if (!target || from < 0 || beforeId === id) return tasks;
  const task = tasks[from]!;
  const rest = tasks.filter((item) => item.id !== id);
  const inTarget = (item: Task) => stateIdOf(item, list) === stateId;

  let at: number;
  const before = beforeId ? rest.findIndex((item) => item.id === beforeId) : -1;
  if (before >= 0 && inTarget(rest[before]!)) {
    at = before;
  } else {
    let last = -1;
    rest.forEach((item, index) => {
      if (inTarget(item)) last = index;
    });
    at = last >= 0 ? last + 1 : rest.length;
  }

  const unchanged = inTarget(task) && at === from;
  if (unchanged) return tasks;

  const moved: Task = { ...task, ...patch, stateId: target.id, status: target.category };
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}
