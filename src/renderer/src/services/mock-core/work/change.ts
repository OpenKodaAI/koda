import type { Task, TaskActor } from '@koda/contracts/entities/tasks';
import type { WorkflowState } from '@koda/contracts/entities/workflow';
import { isClosed } from './filter';
import { labelCode, requireLabel } from './labels';
import type { MockWork, StoredEvent, TaskRow } from './rows';

export interface TaskChange {
  title?: string | undefined;
  description?: string | undefined;
  priority?: Task['priority'] | undefined;
  dueAt?: string | null | undefined;
  repoId?: Task['repoId'] | undefined;
  labels?: readonly string[] | undefined;
  waitingReason?: string | null | undefined;
  assignee?: string | null | undefined;
  /** The lead decides; nobody is assigned until it answers. */
  lead?: boolean;
  move?: {
    state: WorkflowState;
    place?: string | null | undefined;
    via?: StoredEvent['via'];
    code?: string;
    /** An undo leaves no entry of its own. */
    silent?: boolean;
  };
  /** Subtasks or links were written beside it. */
  touched?: boolean;
}

export const USER: TaskActor = { kind: 'user' };
export const SYSTEM: TaskActor = { kind: 'system' };

export const LABELS_PER_TASK = 200;

/** Which of the two the caller has to follow up on. */
export interface Applied {
  moved: boolean;
  assigned: boolean;
}

const drop = <K extends keyof Task>(task: Task, key: K) => {
  Reflect.deleteProperty(task, key);
};

function setMove(work: MockWork, row: TaskRow, move: NonNullable<TaskChange['move']>): boolean {
  const { task } = row;
  const { state } = move;
  if (state.id === task.stateId) {
    if (move.place !== undefined) work.place(row, move.place);
    return false;
  }
  const from = task.stateId;
  row.preWait = state.category === 'needs-you' ? from : null;
  row.closedAt = isClosed(state.category) ? (row.closedAt ?? work.kernel.now()) : null;
  drop(task, 'waitingReason');
  task.stateId = state.id;
  task.status = state.category;
  work.place(row, move.place);
  return true;
}

/** One change of a task: the row, its history, its version and one feed entry (L17 §5.1). */
export function applyChange(
  work: MockWork,
  row: TaskRow,
  change: TaskChange,
  actor: TaskActor = USER,
): Applied {
  const { task } = row;
  const history: (Pick<StoredEvent, 'code'> & Partial<StoredEvent>)[] = [];
  let edited = change.touched ?? false;
  if (change.title !== undefined && change.title !== task.title) {
    task.title = change.title;
    history.push({ code: '::title' });
    edited = true;
  }
  if (change.description !== undefined && change.description !== task.description) {
    task.description = change.description;
    edited = true;
  }
  if (change.priority !== undefined && change.priority !== task.priority) {
    task.priority = change.priority;
    history.push({ code: `::priority:${change.priority}` });
    edited = true;
  }
  if (change.dueAt !== undefined && change.dueAt !== (task.dueAt ?? null)) {
    if (change.dueAt === null) drop(task, 'dueAt');
    else task.dueAt = change.dueAt;
    history.push({ code: `::due:${change.dueAt ?? ''}` });
    edited = true;
  }
  if (change.repoId !== undefined && change.repoId !== task.repoId) {
    task.repoId = change.repoId;
    edited = true;
  }
  if (change.labels) {
    const next = [...new Set(change.labels.map(requireLabel))].slice(0, LABELS_PER_TASK);
    const added = next.filter((name) => !task.labels.includes(name));
    const removed = task.labels.filter((name) => !next.includes(name));
    if (added.length + removed.length > 0) {
      task.labels = next;
      history.push({ code: labelCode(added, removed) });
      edited = true;
    }
  }
  const from = task.stateId;
  const moved = change.move !== undefined && setMove(work, row, change.move);
  if (moved && change.move && !change.move.silent) {
    history.push({
      code: change.move.code ?? `::status:${task.stateId}`,
      from,
      ...(change.move.via ? { via: change.move.via } : {}),
    });
  }
  if (change.waitingReason !== undefined && change.waitingReason !== (task.waitingReason ?? null)) {
    if (change.waitingReason === null) drop(task, 'waitingReason');
    else task.waitingReason = change.waitingReason;
    edited = true;
  }
  const to = change.lead ? null : change.assignee;
  const assigned = to !== undefined && to !== (task.assigneeAgentId ?? null);
  if (assigned) {
    if (to === null) drop(task, 'assigneeAgentId');
    else task.assigneeAgentId = to as `agt_${string}`;
    history.push({ code: `::assigned:${to ?? ''}` });
  }
  if (to !== undefined) row.routing = change.lead ?? false;
  if (edited || moved || assigned || change.lead) {
    task.version += 1;
    task.updatedAt = work.kernel.iso();
  }
  for (const event of history) work.log(row, { actor, ...event });
  work.changed(row);
  return { moved, assigned: assigned || (change.lead ?? false) };
}
