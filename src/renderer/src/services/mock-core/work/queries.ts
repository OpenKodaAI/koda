import type { Task, TaskCounts, TaskRef } from '@koda/contracts/entities/tasks';
import { paginate } from '../handlers/lists';
import { matchesFilter, isClosed } from './filter';
import type { MockWork, TaskRow } from './rows';
import type { WorkHandlers } from './shared';

/** "Show closed" goes back this far; a search or a picked state has no limit (L17 §5.8). */
const CLOSED_WINDOW_MS = 90 * 24 * 3_600_000;

const tally = (keys: string[]) => {
  const counts: Record<string, number> = {};
  for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
};

function counts({ rows }: MockWork): TaskCounts {
  return {
    byState: tally(rows.map((row) => row.task.stateId)),
    byLabel: tally(rows.flatMap((row) => row.task.labels)),
    needsYou: rows.filter((row) => row.task.status === 'needs-you').length,
    open: rows.filter((row) => !isClosed(row.task.status)).length,
    openByAgent: tally(
      rows.flatMap((row) =>
        !isClosed(row.task.status) && row.task.assigneeAgentId ? [row.task.assigneeAgentId] : [],
      ),
    ),
  };
}

const ref = ({ task: { id, title, status, stateId } }: TaskRow): TaskRef => ({
  id,
  title,
  status,
  stateId,
});

export const taskQueries = {
  'tasks.list': (input, ctx) => {
    const { work } = ctx.state;
    const oldest = work.kernel.now() - CLOSED_WINDOW_MS;
    const order = work.states().map((state) => state.id);
    const recent = ({ task, closedAt }: TaskRow) =>
      closedAt === null ||
      closedAt >= oldest ||
      Boolean(input.query?.trim()) ||
      Boolean(input.filters?.states?.includes(task.stateId));
    const found = work.rows.filter((row) => matchesFilter(row.task, input) && recent(row));
    const sorted =
      input.sort === 'updated'
        ? [...found].sort((a, b) => (a.task.updatedAt < b.task.updatedAt ? 1 : -1))
        : [...found].sort((a, b) => order.indexOf(a.task.stateId) - order.indexOf(b.task.stateId));
    const tasks: Task[] = sorted.map((row) => row.task);
    return paginate(tasks, input as Record<string, unknown>, 200, 500);
  },
  'tasks.get': ({ id }, { state: { work } }) => work.detail(work.row(id)),
  'tasks.events': (input, { state: { work } }) =>
    paginate(work.events(work.row(input.taskId)), input as Record<string, unknown>, 50, 200),
  'tasks.counts': (_input, ctx) => counts(ctx.state.work),
  'tasks.byKey': ({ keys }, ctx) =>
    Object.fromEntries(
      ctx.state.work.rows
        .filter((row) => keys.includes(row.task.key))
        .map((row) => [row.task.key, ref(row)]),
    ),
} satisfies WorkHandlers;
