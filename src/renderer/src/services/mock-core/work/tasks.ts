import type { Task } from '@koda/contracts/entities/tasks';
import type { TaskStatus } from '@koda/contracts/entities/workflow';
import type { MockContext, MockHandlers } from '../handlers/types';
import { fail } from '../kernel';
import { applyChange, USER, type TaskChange } from './change';
import { externalHandlers } from './external';
import { sourceHandlers } from './sources';
import { isClosed } from './filter';
import { requireLabel } from './labels';
import { checkAgent, newRow } from './new-row';
import { taskQueries } from './queries';
import type { MockWork, TaskRow } from './rows';
import { commented, followChange, isLive, leadId, startAssignee, stopRuns } from './runs';
import { command, type WorkHandlers } from './shared';

/** `tasks.*` of the mock Core (L17 §3.1, §3.2): the refusals of `core/work/board`. */

const LIMITS = { comment: 10_000, subtasks: 100, links: 50 };

function assignment(
  ctx: MockContext,
  value: string | null | undefined,
  current?: string,
): Pick<TaskChange, 'assignee' | 'lead'> {
  if (value === undefined) return {};
  if (value !== 'lead') return { assignee: checkAgent(ctx, value, current) };
  if (!leadId(ctx)) fail('agent.no_lead');
  return { lead: true };
}

const checkRepo = (ctx: MockContext, id: string | undefined) =>
  id === undefined || ctx.state.code.repo(id);

/** One command that answers the task after `run`. */
const edit = <P extends keyof WorkHandlers>(
  path: P,
  run: (row: TaskRow, input: Parameters<NonNullable<WorkHandlers[P]>>[0], ctx: MockContext) => void,
) =>
  command(
    path as 'tasks.update',
    ((input: Parameters<NonNullable<WorkHandlers[P]>>[0], ctx: MockContext) => {
      const { work } = ctx.state;
      const row = work.row((input as { id: string }).id);
      run(row, input, ctx);
      return work.detail(row);
    }) as never,
  ) as unknown as NonNullable<WorkHandlers[P]>;

const subtask = (row: TaskRow, id: string) => {
  const at = row.task.subtasks.findIndex((item) => item.id === id);
  return at < 0 ? fail('rpc.not_found', 'subtask') : at;
};
const touch = (ctx: MockContext, row: TaskRow) =>
  applyChange(ctx.state.work, row, { touched: true });

function requireHref(href: string): string {
  if ([...href].some((char) => char <= ' ' || char === '\u007f')) fail('tasks.bad_link');
  if (/^\/(?![/\\])/.test(href)) return href;
  if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) fail('tasks.bad_link');
  return href;
}

function landing(
  work: MockWork,
  input: { stateId?: string; status?: TaskStatus; start?: boolean },
) {
  if (input.start) return work.firstOf('in-progress');
  if (input.stateId !== undefined) return work.state(input.stateId);
  const kind = input.status ?? 'planned';
  return work.firstOf(isClosed(kind) ? 'planned' : kind);
}

const answer =
  (accept: boolean) => (row: TaskRow, input: { suggestionId: string }, ctx: MockContext) => {
    const found = row.suggestions.find((item) => item.id === input.suggestionId);
    if (!found) fail('tasks.suggestion_not_found');
    row.suggestions = row.suggestions.filter((item) => item !== found);
    const repo = ctx.state.code.repos.get(found.repoId);
    if (accept && repo && found.kind === 'branch') {
      const name = `${repo.owner}/${repo.name}`;
      row.task.development = {
        ...row.task.development,
        branch: { repo: name, name: found.ref, commits: null },
      };
    }
    touch(ctx, row);
  };

const commands: WorkHandlers = {
  'tasks.create': command('tasks.create', (input, ctx) => {
    const { work } = ctx.state;
    checkRepo(ctx, input.repoId);
    const who = assignment(ctx, input.assigneeAgentId);
    if (input.start && !who.assignee && !who.lead) fail('tasks.no_assignee');
    const state = landing(work, input);
    const row = newRow(work, {
      title: input.title,
      description: input.description ?? '',
      stateId: state.id,
      status: state.category,
      priority: input.priority ?? 'none',
      labels: [...new Set((input.labels ?? []).map(requireLabel))],
      ...(who.assignee ? { assigneeAgentId: who.assignee as `agt_${string}` } : {}),
      ...(input.dueAt ? { dueAt: input.dueAt } : {}),
      ...(input.repoId ? { repoId: input.repoId as `rep_${string}` } : {}),
    });
    row.routing = who.lead ?? false;
    row.closedAt = isClosed(state.category) ? work.kernel.now() : null;
    work.place(row, undefined);
    work.log(row, { actor: USER, code: '::created' });
    work.changed(row);
    followChange(ctx, row, { moved: false, assigned: Boolean(who.assignee ?? who.lead) });
    return work.detail(row);
  }),
  'tasks.update': edit('tasks.update', (row, { expectedVersion, patch }, ctx) => {
    const { work } = ctx.state;
    if (expectedVersion !== undefined && expectedVersion !== row.task.version) fail('db.conflict');
    const { assigneeAgentId, stateId, status, ...fields } = patch;
    checkRepo(ctx, fields.repoId);
    const kind = status === row.task.status ? undefined : status;
    const state = stateId ? work.state(stateId) : kind && work.firstOf(kind);
    const applied = applyChange(work, row, {
      ...fields,
      repoId: fields.repoId as Task['repoId'],
      ...assignment(ctx, assigneeAgentId, row.task.assigneeAgentId),
      ...(state ? { move: { state } } : {}),
    });
    followChange(ctx, row, applied);
  }),
  'tasks.move': edit('tasks.move', (row, { stateId, beforeId }, ctx) => {
    const { work } = ctx.state;
    if (beforeId === row.task.id && stateId === row.task.stateId) return;
    const move = { state: work.state(stateId), place: beforeId };
    followChange(ctx, row, applyChange(work, row, { move }));
  }),
  'tasks.comment': command('tasks.comment', (input, ctx) => {
    const { work } = ctx.state;
    const text = input.text;
    if (text.length > LIMITS.comment) fail('tasks.comment_too_long');
    if (!text.trim()) fail('rpc.invalid_input', 'text');
    const row = work.row(input.id);
    if (input.reopenAndStart) {
      if (!row.task.assigneeAgentId) fail('tasks.no_assignee');
      if (isClosed(row.task.status))
        applyChange(work, row, { move: { state: work.firstOf('planned') } });
    }
    const event = work.log(row, { actor: USER, code: '::comment', text });
    row.task.updatedAt = work.kernel.iso();
    work.changed(row);
    commented(ctx, row, text);
    return event;
  }),
  'tasks.addSubtask': edit('tasks.addSubtask', (row, { title }, ctx) => {
    if (row.task.subtasks.length >= LIMITS.subtasks) fail('tasks.subtask_limit');
    row.task.subtasks.push({ id: ctx.kernel.newId('sub'), title, done: false });
    touch(ctx, row);
  }),
  'tasks.renameSubtask': edit('tasks.renameSubtask', (row, input, ctx) => {
    row.task.subtasks[subtask(row, input.subtaskId)]!.title = input.title;
    touch(ctx, row);
  }),
  'tasks.toggleSubtask': edit('tasks.toggleSubtask', (row, input, ctx) => {
    const item = row.task.subtasks[subtask(row, input.subtaskId)]!;
    item.done = !item.done;
    touch(ctx, row);
  }),
  'tasks.removeSubtask': edit('tasks.removeSubtask', (row, input, ctx) => {
    row.task.subtasks.splice(subtask(row, input.subtaskId), 1);
    touch(ctx, row);
  }),
  'tasks.reorderSubtask': edit('tasks.reorderSubtask', (row, { subtaskId, beforeId }, ctx) => {
    if (subtaskId === beforeId) return;
    const [item] = row.task.subtasks.splice(subtask(row, subtaskId), 1);
    const at = beforeId === null ? row.task.subtasks.length : subtask(row, beforeId);
    if (item) row.task.subtasks.splice(at, 0, item);
    touch(ctx, row);
  }),
  'tasks.addLink': edit('tasks.addLink', (row, { kind, label, href }, ctx) => {
    const { links } = row.task;
    const known = links.find((link) => link.href === requireHref(href));
    if (known) Object.assign(known, { kind, label });
    else if (links.length >= LIMITS.links) fail('tasks.link_limit');
    else links.push({ id: ctx.kernel.newId('lnk').slice(4), kind, label, href });
    touch(ctx, row);
  }),
  'tasks.removeLink': edit('tasks.removeLink', (row, { linkId }, ctx) => {
    const at = row.task.links.findIndex((link) => link.id === linkId);
    if (at < 0) fail('rpc.not_found', 'link');
    row.task.links.splice(at, 1);
    touch(ctx, row);
  }),
  'tasks.acceptLinkSuggestion': edit('tasks.acceptLinkSuggestion', answer(true)),
  'tasks.dismissLinkSuggestion': edit('tasks.dismissLinkSuggestion', answer(false)),
  'tasks.start': command('tasks.start', ({ id }, ctx) => {
    const row = ctx.state.work.row(id);
    if (row.task.assigneeAgentId && isLive(row)) fail('tasks.already_running');
    return { runId: startAssignee(ctx, row) };
  }),
  'tasks.stop': command('tasks.stop', ({ id }, ctx) => {
    if (!stopRuns(ctx, ctx.state.work.row(id))) fail('tasks.not_running');
    return { ok: true as const };
  }),
  'tasks.undoTransition': command('tasks.undoTransition', ({ eventId }, ctx) => {
    const { work } = ctx.state;
    const row = work.rows.find((item) => item.history.some((event) => event.id === eventId));
    const event = row?.history.find((item) => item.id === eventId);
    if (!row || !event) fail('rpc.not_found', 'event');
    if (event.via && !event.undone && work.kernel.now() - Date.parse(event.at) > 10 * 60_000)
      fail('tasks.undo_expired');
    if (work.undoable(row)?.id !== event.id || !event.from) fail('tasks.undo_stale');
    event.undone = true;
    applyChange(work, row, { move: { state: work.state(event.from), silent: true } });
    return work.detail(row);
  }),
};

export const taskHandlers = {
  ...taskQueries,
  ...commands,
  ...externalHandlers,
  ...sourceHandlers,
} as unknown as MockHandlers;
