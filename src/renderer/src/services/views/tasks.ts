import type {
  Task as CoreTask,
  TaskActor as CoreActor,
  TaskEvent as CoreEvent,
} from '@koda/contracts/entities/tasks';
import type { ExternalTask, TaskSourceLink } from '@koda/contracts/entities/task-sync';
import type { TaskWorkflow as CoreWorkflow } from '@koda/contracts/entities/workflow';
import type { Task, TaskEvent, TaskPriority } from '@/domain';
import type { InputOf } from '../procedures';
import { coreEntityId, legacyEntityId, legacyRoute } from '../legacy/fixture-ids';

/**
 * Tasks as the screens read them (L30 §5.3): the contract's `Task` (L17 §3.1) with agents, chats
 * and repositories under the ids the routes use (`legacyEntityId`). A task keeps its own id.
 */
export interface TaskView extends Task {
  id: CoreTask['id'];
  stateId: CoreTask['stateId'];
  version: number;
  source: NonNullable<Task['source']>;
}

export type { CoreWorkflow, ExternalTask, TaskSourceLink };
export type TaskListInput = InputOf<'tasks.list'>;
export type TaskPatchInput = InputOf<'tasks.update'>['patch'];
export type TaskCreateInput = InputOf<'tasks.create'>;

const CODE = {
  created: '::created',
  /** A state id; old entries carry a kind, which resolves to the first state of that kind. */
  status: (stateId: string) => `::status:${stateId}`,
  assigned: (agentId: string) => `::assigned:${agentId}`,
  priority: (priority: TaskPriority) => `::priority:${priority}`,
} as const;

/** The history codes of L17 §5.7 the mock's fixtures are written with. */
export const eventCode = CODE;

function toActor(actor: CoreActor): TaskEvent['actor'] {
  return actor.kind === 'agent' ? { kind: 'agent', agentId: legacyEntityId(actor.agentId) } : actor;
}

export function toTaskEventView(event: CoreEvent): TaskEvent {
  const assigned = CODE.assigned('');
  const code = event.code.startsWith(assigned)
    ? CODE.assigned(legacyEntityId(event.code.slice(assigned.length)))
    : event.code;
  return { ...event, actor: toActor(event.actor), code };
}

function toDevelopment(development: NonNullable<CoreTask['development']>): Task['development'] {
  const { branch, pull, run } = development;
  return {
    ...(branch ? { branch } : {}),
    ...(pull
      ? {
          pull: {
            ...pull,
            href: legacyRoute(pull.href),
            ...(pull.reviewerAgentId
              ? { reviewerAgentId: legacyEntityId(pull.reviewerAgentId) }
              : {}),
          },
        }
      : {}),
    ...(run
      ? {
          run: {
            ...run,
            agentId: legacyEntityId(run.agentId),
            ...(run.href ? { href: legacyRoute(run.href) } : {}),
          },
        }
      : {}),
  };
}

const views = new WeakMap<CoreTask, TaskView>();

/** The same row gives the same view, so a list that refetches redraws only what changed. */
export function toTaskView(task: CoreTask): TaskView {
  const known = views.get(task);
  if (known) return known;
  const { development, assigneeAgentId, ...rest } = task;
  const view: TaskView = {
    ...rest,
    ...(assigneeAgentId ? { assigneeAgentId: legacyEntityId(assigneeAgentId) } : {}),
    ...(development ? { development: toDevelopment(development) } : {}),
    links: task.links.map((link) => ({ ...link, href: legacyRoute(link.href) })),
    events: task.events.map(toTaskEventView),
  };
  views.set(task, view);
  return view;
}

export const coreTaskId = (id: string) => coreEntityId('tsk', id) as CoreTask['id'];

/** An agent of the screens, `lead`, or nobody, as `tasks.update` and `tasks.create` take it. */
export function coreAssignee(id: string): NonNullable<TaskCreateInput['assigneeAgentId']> {
  return (id === 'lead' ? id : coreEntityId('agt', id)) as NonNullable<
    TaskCreateInput['assigneeAgentId']
  >;
}
