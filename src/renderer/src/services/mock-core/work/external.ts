import type { TaskPush } from '@koda/contracts/entities/task-sync';
import { linearIssues } from './linear-issues';
import { issue } from '../forge/lists';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import { KodaError } from '@koda/contracts/errors';
import { heldPushes } from '../inbox/pushes';
import { applyChange, SYSTEM, type TaskChange } from './change';
import { importedIssue, importIssue } from './issues';
import { checkAgent, newRow } from './new-row';
import type { MockWork, TaskRow } from './rows';
import { fireRule, followChange } from './runs';
import { command, type WorkHandlers } from './shared';

/** The commands about work of another product (L17 §3.2, §5.5, §5.10). */

const NAME_MAX = 48;

const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** `<owner>/<key>-<slug>` in at most 48 characters; the key always survives (L17 §5.5). */
function branchName(row: TaskRow, owner: string): string {
  const key = row.task.key.toLowerCase();
  const start = `${owner}/${key}`;
  const words = slug(row.task.title);
  const name = words ? `${start}-${words}` : start;
  if (name.length <= NAME_MAX) return name;
  return name.slice(0, Math.max(name.lastIndexOf('-', NAME_MAX), start.length));
}

function project(ctx: MockContext, row: TaskRow, asked: string | undefined) {
  const id = asked ?? row.task.repoId;
  if (id) return ctx.state.code.repo(id);
  const [only, another] = [...ctx.state.code.repos.values()].filter((r) => r.trust === 'trusted');
  return only && !another ? only : fail('tasks.repo_required');
}

const alreadyImported = (row: TaskRow): never => {
  throw new KodaError('tasks.already_imported', { params: { taskId: row.task.id } });
};

export function trackerAccount(ctx: MockContext, source: string, accountId: string): void {
  const accounts = ctx.state.connections.catalogue.get(source)?.view.accounts ?? [];
  if (accounts.find((row) => row.id === accountId)?.status !== 'connected')
    fail('integrations.not_connected');
}

const heldBy = (work: MockWork, source: string, key: string) =>
  work.rows.find((row) => row.task.source === source && row.task.external?.key === key);

/** Writes a value the user chose to one field of the task. */
function fieldChange(work: MockWork, field: TaskPush['field'], value: string): TaskChange {
  switch (field) {
    case 'title':
    case 'description':
      return { [field]: value };
    case 'due':
      return { dueAt: value || null };
    case 'labels':
      return { labels: value.split(',').filter(Boolean) };
    case 'state':
      return { move: { state: work.state(value) } };
    default:
      return {};
  }
}

function settle(row: TaskRow, done: readonly TaskPush[]): void {
  row.pushes = row.pushes.filter((push) => !done.includes(push));
  const { external } = row.task;
  if (!external) return;
  const has = (state: TaskPush['state']) => row.pushes.some((push) => push.state === state);
  external.sync = has('conflict')
    ? 'conflict'
    : has('awaiting-user')
      ? 'held'
      : row.pushes.length
        ? 'pending'
        : 'synced';
}

const imported = (row: TaskRow) => row.task.external ?? fail('tasks.not_external');

export const externalHandlers: WorkHandlers = {
  'tasks.searchExternal': ({ source, accountId, query }, ctx) => {
    trackerAccount(ctx, source, accountId);
    const words = query.trim().toLowerCase();
    // The demo has one tracker account, Linear, with a few issues of its own.
    return (source === 'linear' ? linearIssues : [])
      .filter((item) =>
        [item.key, item.title, item.url].some((t) => t.toLowerCase().includes(words)),
      )
      .slice(0, 25)
      .map(({ description: _, ...item }) => ({
        ...item,
        imported: heldBy(ctx.state.work, source, item.key)?.task.id ?? null,
      }));
  },
  'tasks.importExternal': command('tasks.importExternal', (input, ctx) => {
    const { work } = ctx.state;
    const assignee = checkAgent(ctx, input.assigneeAgentId ?? null);
    trackerAccount(ctx, input.source, input.accountId);
    const item = (input.source === 'linear' ? linearIssues : []).find(
      ({ ref, key, url }) => [ref, key, url].includes(input.ref) || key === input.ref.toUpperCase(),
    );
    if (!item) fail('tasks.external_not_found');
    const known = heldBy(work, input.source, item.key);
    if (known) alreadyImported(known);
    const link = work.links.find((one) => one.accountId === input.accountId);
    const row = newRow(work, {
      title: item.title,
      description: item.description,
      source: input.source,
      external: {
        key: item.key,
        url: item.url,
        sync: 'synced',
        ...(link ? { linkId: link.id } : {}),
      },
      ...(assignee ? { assigneeAgentId: assignee as `agt_${string}` } : {}),
    });
    work.place(row, undefined);
    work.log(row, { actor: SYSTEM, code: `::created:${input.source}` });
    work.changed(row);
    return work.detail(row);
  }),
  'tasks.importIssue': command('tasks.importIssue', (input, ctx) => {
    const { work } = ctx.state;
    const assignee = checkAgent(ctx, input.assigneeAgentId ?? null);
    const known = importedIssue(work, input.repoId, input.number);
    if (known) alreadyImported(known);
    const found = issue(ctx, input);
    if (!found.url) fail('forge.action_unsupported');
    return work.detail(importIssue(ctx, found, assignee ?? undefined));
  }),
  'tasks.unlinkExternal': command('tasks.unlinkExternal', ({ id }, ctx) => {
    const { work } = ctx.state;
    const row = work.row(id);
    const external = imported(row);
    external.sync = 'disconnected';
    delete external.linkId;
    delete row.issue;
    row.pushes = [];
    row.task.source = 'koda';
    applyChange(work, row, { touched: true });
    return work.detail(row);
  }),
  'tasks.resolvePush': command('tasks.resolvePush', ({ id, outboxIds, action, edited }, ctx) => {
    const { work } = ctx.state;
    const row = work.row(id);
    const held = heldPushes(row);
    const chosen = outboxIds ? held.filter((push) => outboxIds.includes(push.id)) : held;
    if (chosen.length === 0 || chosen.length < (outboxIds?.length ?? 0))
      fail('tasks.push_not_found');
    // The demo tracker takes a value the moment it is sent.
    settle(row, chosen);
    if (heldPushes(row).length === 0) ctx.state.inbox.settle(row, held);
    ctx.kernel.change('inbox', null);
    const change = action === 'push' && edited ? fieldChange(work, edited.field, edited.value) : {};
    followChange(ctx, row, applyChange(work, row, { ...change, touched: true }));
    return work.detail(row);
  }),
  'tasks.resolveConflict': command('tasks.resolveConflict', ({ id, field, keep }, ctx) => {
    const { work } = ctx.state;
    const row = work.row(id);
    const push = row.pushes.find((item) => item.state === 'conflict' && item.field === field);
    if (!push) fail('tasks.no_conflict');
    settle(row, [push]);
    const change = keep === 'koda' ? fieldChange(work, field, push.value) : {};
    applyChange(work, row, { ...change, touched: true });
    return work.detail(row);
  }),
  'tasks.createBranch': command('tasks.createBranch', ({ id, repoId }, ctx) => {
    const { work } = ctx.state;
    const row = work.row(id);
    const repo = project(ctx, row, repoId);
    if (repo.trust !== 'trusted') fail('code.untrusted');
    if (repo.git === false) fail('git.not_a_repository');
    const agent = ctx.state.agents.find((item) => item.id === row.task.assigneeAgentId);
    const branch = branchName(row, (agent && slug(agent.name)) || 'koda');
    if (row.task.development?.branch?.name === branch) fail('git.command_failed');
    row.task.development = {
      ...row.task.development,
      branch: { repo: `${repo.owner}/${repo.name}`, name: branch, commits: null },
    };
    applyChange(work, row, { touched: true });
    fireRule(ctx, row, 'branch-created');
    return { branch };
  }),
  'tasks.rebuildDevelopment': command('tasks.rebuildDevelopment', () => ({ ok: true as const })),
};
