import type { TaskStatus } from '@koda/contracts/entities/workflow';
import type { StateRow } from './states';

/**
 * What a built-in state nobody renamed is called on screen, in every shipped language (L17 §5.6).
 * Only compared with a new name, never sent; `state-names.test.ts` keeps it equal to the locales.
 */
export const BUILT_IN_NAMES: Readonly<Record<TaskStatus, readonly string[]>> = {
  backlog: ['Backlog'],
  'needs-you': ['Needs you', 'Precisa de você'],
  planned: ['Planned', 'Planejadas'],
  'in-progress': ['In progress', 'Em andamento'],
  'in-review': ['In review', 'Em revisão'],
  done: ['Done', 'Concluídas'],
  cancelled: ['Cancelled', 'Canceladas'],
};

export const cleanName = (name: string): string => name.trim().replace(/\s+/g, ' ');

/** Whether another state already shows this name in some language. */
export function nameTaken(states: readonly StateRow[], name: string, exceptId?: string): boolean {
  const wanted = name.toLowerCase();
  return states.some(
    (state) =>
      state.id !== exceptId &&
      (state.name === null ? BUILT_IN_NAMES[state.category] : [state.name]).some(
        (shown) => shown.toLowerCase() === wanted,
      ),
  );
}
