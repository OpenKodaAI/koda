import { create } from 'zustand';
import type { Task, WorkflowState } from '@/domain';
import { stateIdOf } from '../lib/meta';
import { moveTask } from '../lib/move';
import { defaultState } from '../lib/workflow';

/** A change the user made that the lists do not hold yet. */
export type PendingChange =
  | { kind: 'patch'; taskId: string; patch: Partial<Task> }
  | { kind: 'move'; taskId: string; stateId: string; beforeId: string | null };

interface PendingState {
  changes: (PendingChange & { key: number })[];
  /** Shows the change at once; the answer is the key that takes it away again. */
  begin: (change: PendingChange) => number;
  end: (key: number) => void;
}

let lastKey = 0;

/**
 * Changes on their way to the Core (R4360). The board reads one paged list per column, and a cache
 * patch reaches one list only, so a card that crosses columns is drawn from here until the lists
 * are read again or the Core refuses.
 */
export const usePendingTasks = create<PendingState>()((set) => ({
  changes: [],
  begin: (change) => {
    const key = ++lastKey;
    set((state) => ({ changes: [...state.changes, { ...change, key }] }));
    return key;
  },
  end: (key) => set((state) => ({ changes: state.changes.filter((item) => item.key !== key) })),
}));

/** The kind follows the state, as it does in the Core. */
function withKind(task: Task, patch: Partial<Task>, states: WorkflowState[]): Task {
  const next = { ...task, ...patch };
  if (patch.stateId) {
    const state = states.find((item) => item.id === patch.stateId);
    return state ? { ...next, status: state.category } : { ...next, stateId: task.stateId };
  }
  return patch.status ? { ...next, stateId: defaultState(states, patch.status).id } : next;
}

/** The tasks as they will be once every pending change is accepted. */
export function applyPending<T extends Task>(
  tasks: T[],
  changes: PendingChange[],
  states: WorkflowState[],
): T[] {
  return changes.reduce<T[]>((list, change) => {
    if (change.kind === 'patch') {
      if (!list.some((task) => task.id === change.taskId)) return list;
      return list.map((task) =>
        task.id === change.taskId ? (withKind(task, change.patch, states) as T) : task,
      );
    }
    return moveTask(list, change.taskId, change.stateId, change.beforeId, {}, states) as T[];
  }, tasks);
}

/** Two lists can both hold a task while one of them is still old: the newest version wins. */
export function newestOnce<T extends Task>(tasks: T[]): T[] {
  const best = new Map<string, T>();
  for (const task of tasks) {
    const known = best.get(task.id);
    if (!known || (task.version ?? 0) > (known.version ?? 0)) best.set(task.id, task);
  }
  return best.size === tasks.length ? tasks : tasks.filter((task) => best.get(task.id) === task);
}

export const inState = (task: Task, stateId: string, states: WorkflowState[]) =>
  stateIdOf(task, states) === stateId;
