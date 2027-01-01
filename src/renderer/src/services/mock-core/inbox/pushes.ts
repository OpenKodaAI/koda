import type { TaskPush } from '@koda/contracts/entities/task-sync';
import type { MockWork, TaskRow } from '../work/rows';

/** The changes of a task that wait for the person before they go to the tracker (L17 §5.10.5). */
export const heldPushes = (row: TaskRow): TaskPush[] =>
  row.pushes.filter((push) => push.state === 'awaiting-user');

export const heldTasks = (work: MockWork): TaskRow[] =>
  work.rows.filter((row) => heldPushes(row).length > 0);

/** When the newest of the held changes came. */
export const heldSince = (pushes: readonly TaskPush[]): string =>
  pushes.map((push) => push.since).reduce((a, b) => (a > b ? a : b), '');
