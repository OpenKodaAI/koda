import { publishEvent, type WriteTx } from '../../db';
import type { BoardCtx } from './context';
import type { TaskChanged, Writer } from './ports';
import { factsOf, type TaskRow } from './rows';

/** Tells the rest of the Core about a move and an assignment, and lets a run start. */
export function announce(
  ctx: BoardCtx,
  tx: WriteTx,
  row: TaskRow,
  writer: Writer,
  what: Pick<TaskChanged, 'assignment' | 'move' | 'start'>,
): void {
  const { move, assignment } = what;
  if (move)
    publish(ctx, tx, 'task.status_changed', writer, {
      taskId: row.id,
      fromStateId: move.from,
      toStateId: move.to,
      ...(move.via ? { via: move.via } : {}),
    });
  if (!move && !assignment) return;
  const startsRun = ctx.runHooks?.changed({ task: factsOf(row), by: writer, ...what }, tx) ?? false;
  if (assignment && assignment.from !== assignment.to)
    publish(ctx, tx, 'task.assigned', writer, {
      taskId: row.id,
      ...(assignment.to === null ? {} : { agentId: assignment.to }),
      startsRun,
    });
}

export type TaskEventName =
  'task.created' | 'task.updated' | 'task.status_changed' | 'task.assigned' | 'task.commented';

/** Payloads name rows; the words stay in them (L17 §3.5). `publishEvent` checks the shape. */
export function publish(
  ctx: BoardCtx,
  tx: WriteTx,
  name: TaskEventName,
  writer: Writer,
  payload: { taskId: string } & Record<string, unknown>,
): void {
  publishEvent(ctx, tx, name, writer.principal, { ...payload, actor: writer.actor } as never, {
    entityKind: 'task',
    entityId: payload.taskId,
    ...(writer.run ? { runId: writer.run.runId } : {}),
  });
}

/** The task now stands for an issue of a tracker (§3.5). */
export function publishLinked(
  ctx: BoardCtx,
  tx: WriteTx,
  taskId: string,
  {
    source,
    ref,
    linkId,
  }: {
    source: 'github' | 'gitlab' | 'linear' | 'jira';
    ref: string;
    linkId?: string | null | undefined;
  },
): void {
  publishEvent(
    ctx,
    tx,
    'task.external_linked',
    'system',
    {
      taskId: taskId as `tsk_${string}`,
      source,
      externalRef: ref,
      ...(linkId ? { linkId: linkId as `tsl_${string}` } : {}),
    },
    { entityKind: 'task', entityId: taskId },
  );
}

/** One row reaches both the `tasks` and the `task:<id>` subscribers (L01 §5.8). */
export function feedTask(ctx: BoardCtx, tx: WriteTx, taskId: string): void {
  ctx.feed.append(tx, [{ topic: 'tasks', entityId: taskId, op: 'upsert' }]);
}
