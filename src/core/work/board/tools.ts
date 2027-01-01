import type { Task } from '@koda/contracts/entities/tasks';
import { KodaError } from '../../kernel';
import type { ToolResult, WorkTool, WorkTools } from '../../tools';
import type { BoardCtx } from './context';
import type { RunFacts } from './ports';
import { listTasks, taskDetail } from './queries';
import type { TaskToolWrites } from './tool-writes';

/** What a model may do to the board (L17 §3.4). */

const LIST_PAGE = 50;

const summary = (task: Task) => ({
  task_id: task.id,
  key: task.key,
  title: task.title,
  state_id: task.stateId,
  status: task.status,
  priority: task.priority,
  assignee_agent_id: task.assigneeAgentId ?? null,
  labels: task.labels,
  due_at: task.dueAt ?? null,
  source: task.source,
});

export function taskTools(ctx: BoardCtx, writes: TaskToolWrites) {
  const runOf = (runId: string): RunFacts => {
    const run = ctx.runs.facts(runId);
    if (!run) throw new KodaError('tool.unavailable');
    return run;
  };
  const write = <N extends keyof TaskToolWrites>(name: N): WorkTool<N> => ({
    execute: async (input, call) => {
      const run = runOf(call.runId);
      return ctx.db.write((tx) => writes[name](tx, input, run));
    },
  });
  /** Words from a tracker or from a run that read untrusted text make the reader careful too. */
  const result = (output: unknown, tool: string, tasks: readonly Task[]): ToolResult => {
    const tainted = ctx.db.conn.prepare(
      `select 1 from tasks where id in (select value from json_each(?))
          and (origin_tainted = 1 or source <> 'koda')`,
    );
    const marked = tainted.get(JSON.stringify(tasks.map((task) => task.id))) !== undefined;
    return { output, untrusted: marked ? { source: tool, origin: 'task' } : null };
  };

  return {
    task_create: write('task_create'),
    task_update: write('task_update'),
    task_comment: write('task_comment'),
    task_list: {
      execute: async ({ filter = {}, cursor }) => {
        const page = listTasks(ctx, {
          filters: {
            states: filter.state_ids,
            assignees: filter.assignee_agent_ids,
            priorities: filter.priorities,
            labels: filter.labels,
          },
          query: filter.query,
          cursor,
          limit: LIST_PAGE,
        });
        return result(
          { tasks: page.items.map(summary), next_cursor: page.nextCursor },
          'task_list',
          page.items,
        );
      },
    },
    task_get: {
      execute: async ({ task_id }) => {
        const task = taskDetail(ctx, task_id);
        return result(
          {
            ...summary(task),
            description: task.description,
            waiting_reason: task.waitingReason ?? null,
            subtasks: task.subtasks,
            links: task.links.map(({ kind, label, href }) => ({ kind, label, href })),
            history: task.events.map(({ at, actor, code, text }) => ({
              at,
              actor,
              code,
              ...(text ? { text } : {}),
            })),
          },
          'task_get',
          [task],
        );
      },
    },
  } satisfies WorkTools;
}
