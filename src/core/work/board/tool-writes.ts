import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { WORK_TOOL_LIMITS, type ToolResult, type WorkTool } from '../../tools';
import { applyChange } from './change';
import { addComment } from './comments';
import { agentWriter, type BoardCtx } from './context';
import { createTask } from './create';
import { editSubtasks, replaceSubtasks } from './parts';
import type { RunFacts } from './ports';
import { requireTask, type TaskRow } from './rows';
import { assignable } from './service';
import { requireState } from './states';

/**
 * What an agent writes on the board (L17 §3.4), in the transaction of whoever asks for it. A
 * refusal is `guardrail.denied`.
 */

const denied = (reason: string): KodaError =>
  new KodaError('guardrail.denied', { params: { reason } });

const orNull = (iso: string | null): number | null => (iso === null ? null : Date.parse(iso));

/**
 * Only a hand-off of the caller's own task, or the lead's answer about the task it routes, may name
 * another agent (R55): text inside a task cannot put work on an agent elsewhere.
 */
function mayAssign(run: RunFacts, task: TaskRow): boolean {
  return task.assignee_agent_id === run.agentId || run.routesTaskId === task.id;
}

type Name = 'task_create' | 'task_update' | 'task_comment';
type Input<N extends Name> = Parameters<WorkTool<N>['execute']>[0];
export type TaskToolWrites = {
  [N in Name]: (tx: WriteTx, input: Input<N>, run: RunFacts) => ToolResult;
};

export function taskWrites(ctx: BoardCtx): TaskToolWrites {
  return {
    task_create(tx, input, run) {
      if (run.chainDepth + 1 > ctx.maxChainDepth()) throw new KodaError('tasks.chain_limit');
      const made = run.tasksCreated ?? ctx.runs.tasksCreated(run.runId);
      if (made >= WORK_TOOL_LIMITS.tasksCreatedPerRun) throw denied('task_limit');
      const task = createTask(
        ctx,
        tx,
        {
          title: input.title,
          description: input.description,
          priority: input.priority,
          labels: input.labels,
          assignee: assignable(ctx, input.assignee_agent_id ?? null),
          ...(input.due_at === undefined ? {} : { dueAt: Date.parse(input.due_at) }),
        },
        agentWriter(run),
      );
      return {
        output: { task_id: task.id, key: `KODA-${task.key_n.toString()}` },
        blocks: [{ type: 'task', taskId: task.id }],
      };
    },
    task_update(tx, input, run) {
      const writer = agentWriter(run);
      const task = requireTask(tx, input.task_id);
      const { assignee_agent_id: agent, waiting_reason: reason } = input;
      if (agent !== undefined && !mayAssign(run, task)) throw denied('assignee');
      const state = input.state_id === undefined ? undefined : requireState(tx, input.state_id);
      const waits = state?.category === 'needs-you';
      if (waits !== (reason !== undefined)) throw denied('waiting_reason');
      const { subtasks } = input;
      const row = subtasks
        ? editSubtasks(ctx, tx, task.id, writer, (rows) => replaceSubtasks(ctx, rows, subtasks))
        : task;
      applyChange(
        ctx,
        tx,
        row,
        {
          title: input.title,
          description: input.description,
          priority: input.priority,
          labels: input.labels,
          waitingReason: reason,
          ...(input.due_at === undefined ? {} : { dueAt: orNull(input.due_at) }),
          ...(agent === undefined
            ? {}
            : { assignee: assignable(ctx, agent, task.assignee_agent_id) }),
          ...(state ? { move: { state, cause: 'move' as const } } : {}),
        },
        writer,
      );
      return { output: { task_id: input.task_id } };
    },
    task_comment(tx, input, run) {
      const event = addComment(
        ctx,
        tx,
        { taskId: input.task_id, text: input.text },
        agentWriter(run),
      );
      return { output: { event_id: event.id } };
    },
  };
}
