import type { Task, TaskEvent } from '@koda/contracts/entities/tasks';
import type { TaskRow } from '../board';
import type { TaskRunDeps } from './ports';

/**
 * What a run of a task reads first (L17 §5.3). Words of the user stand as they are. Everything a
 * tracker, an agent or a forge wrote is wrapped as data, so it can describe the work but not
 * order it.
 */

const COMMENTS = 20;
/** Of all comments together; the oldest go first. */
const COMMENTS_MAX = 24_000;

export interface Handoff {
  from: string;
  text: string;
}

const list = (name: string, items: readonly string[]) =>
  items.length === 0 ? [] : [`${name}:\n${items.map((item) => `- ${item}`).join('\n')}`];

function facts(task: Task): string {
  return [
    `Task ${task.key} (task_id ${task.id})`,
    `State: ${task.stateId} (${task.status})`,
    `Priority: ${task.priority}`,
    ...(task.dueAt ? [`Due: ${task.dueAt}`] : []),
  ].join('\n');
}

function details(task: Task): string {
  const { branch, pull } = task.development ?? {};
  return [
    ...list('Labels', task.labels),
    ...list(
      'Subtasks',
      task.subtasks.map((part) => `[${part.done ? 'x' : ' '}] ${part.title} (${part.id})`),
    ),
    ...list(
      'Links',
      task.links.map((link) => `${link.label}: ${link.href}`),
    ),
    ...(branch ? [`Branch: ${branch.name} in ${branch.repo}`] : []),
    ...(pull ? [`Pull request: #${pull.number.toString()} ${pull.title} (${pull.stage})`] : []),
  ].join('\n\n');
}

function commentsOf(deps: TaskRunDeps, taskId: string, without?: string): string[] {
  const kept: string[] = [];
  let room = COMMENTS_MAX;
  const comments = deps.board.reads.comments(taskId, COMMENTS);
  for (const event of comments.reverse()) {
    if (event.id === without) continue;
    if (event.text.length > room) break;
    room -= event.text.length;
    kept.unshift(comment(deps, event));
  }
  return kept;
}

function comment(deps: TaskRunDeps, { actor, at, text }: TaskEvent): string {
  if (actor.kind === 'user') return `The user, ${at}:\n${text}`;
  const who = actor.kind === 'external' ? `[${actor.name}] ` : '';
  return `${actor.kind === 'agent' ? 'An agent' : 'Somebody outside Koda'}, ${at}:\n${deps.untrusted(
    `${who}${text}`,
    actor.kind === 'agent' ? 'task_comment' : 'issue_comment',
  )}`;
}

/** The task as text. `comment` is the one that started the run; it stands at the end. */
export function taskText(
  deps: TaskRunDeps,
  row: TaskRow,
  extra: { handoff?: Handoff | undefined; commentId?: string | undefined } = {},
): string {
  const task = deps.board.reads.detail(row.id);
  // The user's own words: nobody but the user ever wrote the title or the description.
  const own = row.source === 'koda' && row.origin_source === 'owner' && row.origin_tainted === 0;
  const words = [task.title, task.description].filter(Boolean).join('\n\n');
  const parts = details(task);
  const comments = commentsOf(deps, row.id, extra.commentId);
  return [
    facts(task),
    own ? words : deps.untrusted(words, row.source === 'koda' ? 'task' : 'issue'),
    ...(parts ? [deps.untrusted(parts, 'task_details')] : []),
    ...(comments.length > 0 ? ['Comments:', ...comments] : []),
    ...(extra.handoff
      ? [
          `${extra.handoff.from} worked on this task before you. The end of that work:`,
          deps.untrusted(extra.handoff.text, 'handoff'),
        ]
      : []),
  ].join('\n\n');
}

/** What the lead gets: the task and who could do it. */
export function routingText(deps: TaskRunDeps, row: TaskRow): string {
  const team = deps.agents.team().map(({ id, name, role }) => `- ${id}: ${name}, ${role}`);
  return [
    'Decide which agent should do this task. Then call task_update with this task_id and the ' +
      'assignee_agent_id of that agent. Do not do the task yourself and do not create others.',
    taskText(deps, row),
    `The team:\n${team.join('\n')}`,
  ].join('\n\n');
}

/** A comment that joins a conversation which already knows the task. */
export const commentText = (key: string, text: string): string => `Comment on ${key}:\n\n${text}`;
