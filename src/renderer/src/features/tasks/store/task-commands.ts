import type { Task, TaskPriority } from '@/domain';
import {
  coreAssignee,
  coreTaskId,
  refetchMounted,
  runCommand,
  type CommandPath,
  type InputOf,
  type OutputOf,
  type TaskPatchInput,
  type TaskView,
} from '@/services';
import { usePendingTasks, type PendingChange } from './pending-store';

/** What the screens can change on a task. `null` clears the field. */
export interface TaskEdit {
  title?: string;
  description?: string;
  stateId?: string;
  priority?: TaskPriority;
  labels?: string[];
  /** An agent, `lead` for the team's lead, or nobody. */
  assigneeAgentId?: string | null;
  dueAt?: string | null;
  waitingReason?: null;
}

type TaskPath = Extract<CommandPath, `tasks.${string}`>;
type Value<P extends CommandPath> = OutputOf<P> extends { value: infer V } ? V : never;

/** The last edit of each task: the next one builds on the version it left behind. */
const tails = new Map<string, Promise<number | undefined>>();

/** Runs `path` after the task's earlier edits; `undefined` when the Core refused (it said why). */
async function inTurn<P extends TaskPath>(
  taskId: string,
  path: P,
  inputOf: (version: number | undefined) => InputOf<P>,
  change?: PendingChange,
): Promise<Value<P> | undefined> {
  const pending = usePendingTasks.getState();
  const key = change ? pending.begin(change) : undefined;
  const before = tails.get(taskId);
  const run = (async () => {
    const version = await before;
    return (await runCommand(path, inputOf(version))) as Value<P>;
  })();
  const tail = run.then(
    (value) => (value as { version?: number } | undefined)?.version,
    () => undefined,
  );
  tails.set(taskId, tail);
  void tail.then(() => {
    if (tails.get(taskId) === tail) tails.delete(taskId);
  });
  try {
    const value = await run;
    if (change && crossesColumns(change)) await refetchMounted('tasks.list');
    return value;
  } catch {
    // The data layer already told the user (a toast, or "Changed elsewhere").
    return undefined;
  } finally {
    if (key !== undefined) pending.end(key);
  }
}

const crossesColumns = (change: PendingChange) =>
  change.kind === 'move' || change.patch.stateId !== undefined;

/** Moves a task into a state, before another one or last. */
export async function moveTask(
  taskId: string,
  stateId: string,
  beforeId: string | null,
): Promise<boolean> {
  const id = coreTaskId(taskId);
  const input = {
    id,
    stateId: stateId as TaskView['stateId'],
    beforeId: beforeId === null ? null : coreTaskId(beforeId),
  };
  const change = { kind: 'move', taskId, stateId, beforeId } as const;
  return (await inTurn(taskId, 'tasks.move', () => input, change)) !== undefined;
}

function toPatch(edit: TaskEdit): TaskPatchInput {
  const { assigneeAgentId, stateId, ...rest } = edit;
  return {
    ...rest,
    ...(stateId === undefined ? {} : { stateId: stateId as TaskView['stateId'] }),
    ...(assigneeAgentId === undefined
      ? {}
      : { assigneeAgentId: assigneeAgentId === null ? null : coreAssignee(assigneeAgentId) }),
  };
}

function toPreview(edit: TaskEdit): Partial<Task> {
  const preview: Partial<Task> = {};
  for (const [field, value] of Object.entries(edit)) {
    if (field === 'assigneeAgentId' && value === 'lead') continue;
    Object.assign(preview, { [field]: value ?? undefined });
  }
  return preview;
}

/**
 * Edits a task. `version` is the one the user was looking at: with it, a value someone else wrote
 * meanwhile is not replaced (`db.conflict`). A single choice (state, agent, priority, due date) is
 * sent without one, the last choice wins (R4361). Answers the version that the edit made, or false.
 */
export async function editTask(
  taskId: string,
  edit: TaskEdit,
  version?: number,
): Promise<number | false> {
  const change = { kind: 'patch', taskId, patch: toPreview(edit) } as const;
  const done = await inTurn(
    taskId,
    'tasks.update',
    (own) => ({
      id: coreTaskId(taskId),
      ...(version === undefined ? {} : { expectedVersion: Math.max(own ?? 0, version) }),
      patch: toPatch(edit),
    }),
    change,
  );
  return done?.version ?? false;
}

/** Any other command on one task, in turn with its edits. */
export function onTask<P extends TaskPath>(
  taskId: string,
  path: P,
  input: Omit<InputOf<P>, 'id' | 'idempotencyKey'>,
  change?: PendingChange,
): Promise<Value<P> | undefined> {
  return inTurn(
    taskId,
    path,
    () => ({ ...input, id: coreTaskId(taskId) }) as unknown as InputOf<P>,
    change,
  );
}

export async function undoMove(eventId: string): Promise<boolean> {
  try {
    await runCommand('tasks.undoTransition', {
      eventId: eventId as InputOf<'tasks.undoTransition'>['eventId'],
    });
    await refetchMounted('tasks.list');
    return true;
  } catch {
    return false;
  }
}
