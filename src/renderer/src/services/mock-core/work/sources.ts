import type { TaskSourceLink } from '@koda/contracts/entities/task-sync';
import { ago, DAY } from '../../../mocks/time';
import type { MockContext } from '../handlers/types';
import { fail, fixtureId } from '../kernel';
import { trackerAccount } from './external';
import { defaultStateMap, linearTeam, teamPreview } from './linear-team';
import { checkAgent } from './new-row';
import { command, type WorkHandlers } from './shared';

/** `taskSources.*` (L17 §3.1, §3.2): the links of the demo to one Linear team. */

const LINKS = 50;

/** The link that the demo tasks of Linear belong to. */
export function seedSources({ work, connections }: MockContext['state']): void {
  const [account] = connections.catalogue.get('linear')?.view.accounts ?? [];
  if (!account) return;
  const id = fixtureId('tsl', 'linear-acm');
  account.apiCredentialSet = true;
  work.links = [
    {
      id,
      source: 'linear',
      accountId: account.id,
      scopeKind: 'linear-team',
      scopeId: linearTeam.id,
      scopeName: linearTeam.name,
      transport: 'api',
      importMode: 'manual',
      filter: '',
      twoWay: true,
      pushAgentComments: false,
      pushAgentText: false,
      assignUpstream: false,
      stateMap: defaultStateMap(work),
      assigneeMap: {},
      defaultAssigneeAgentId: null,
      state: 'active',
      pendingPushes: 0,
      conflicts: 0,
      lastSyncedAt: ago(4),
      createdAt: ago(20 * DAY),
      updatedAt: ago(20 * DAY),
    },
  ];
  for (const { task } of work.rows)
    if (task.source === 'linear' && task.external && task.external.sync !== 'disconnected')
      task.external.linkId = id;
}

const tasksOf = (ctx: MockContext, id: string) =>
  ctx.state.work.rows.filter((row) => row.task.external?.linkId === id);

const linkOf = (ctx: MockContext, id: string): TaskSourceLink =>
  ctx.state.work.links.find((link) => link.id === id) ?? fail('rpc.not_found');

function view(ctx: MockContext, link: TaskSourceLink): TaskSourceLink {
  const pushes = tasksOf(ctx, link.id).flatMap((row) => row.pushes);
  const conflicts = pushes.filter((push) => push.state === 'conflict').length;
  return { ...structuredClone(link), conflicts, pendingPushes: pushes.length - conflicts };
}

interface Tracker {
  source: string;
  accountId: string;
}
const hasApi = (ctx: MockContext, link: Tracker) =>
  ctx.state.connections.catalogue
    .get(link.source)
    ?.view.accounts.some((row) => row.id === link.accountId && row.apiCredentialSet) ?? false;

interface Patch {
  importMode?: TaskSourceLink['importMode'] | undefined;
  filter?: string | undefined;
  stateMap?: { in: Record<string, string>; out: Record<string, unknown> } | undefined;
  assigneeMap?: Record<string, string> | undefined;
  defaultAssigneeAgentId?: string | null | undefined;
}

/** What `create` and `update` both refuse. */
function check(ctx: MockContext, at: Tracker, patch: Patch): void {
  if (patch.importMode === 'auto' && !hasApi(ctx, at)) fail('integrations.api_credential_required');
  for (const id of Object.values(patch.stateMap?.in ?? {})) ctx.state.work.state(id);
  for (const id of Object.keys(patch.stateMap?.out ?? {})) ctx.state.work.state(id);
  for (const id of Object.values(patch.assigneeMap ?? {})) checkAgent(ctx, id);
  checkAgent(ctx, patch.defaultAssigneeAgentId ?? null);
  // The demo tracker reads a filter as `field:value` words.
  if (patch.filter?.split(/\s+/).some((word) => word && !/^\w+:\S+$/.test(word)))
    fail('tasks.invalid_filter');
}

function changed(ctx: MockContext, link: TaskSourceLink): TaskSourceLink {
  link.updatedAt = ctx.kernel.iso();
  ctx.kernel.change('taskSources', null);
  return view(ctx, link);
}

/** Values that will not be sent any more leave their tasks (§5.10.7). */
function drop(ctx: MockContext, id: string, unlink: boolean): void {
  for (const row of tasksOf(ctx, id)) {
    const { external } = row.task;
    row.pushes = [];
    if (external) external.sync = unlink ? 'disconnected' : 'synced';
    if (external && unlink) delete external.linkId;
    ctx.state.work.changed(row);
  }
  ctx.kernel.change('inbox', null);
}

export function removeLinks(ctx: MockContext, gone: (link: TaskSourceLink) => boolean): void {
  const { work } = ctx.state;
  const links = work.links.filter(gone);
  if (links.length === 0) return;
  for (const link of links) drop(ctx, link.id, true);
  work.links = work.links.filter((link) => !links.includes(link));
  ctx.kernel.change('taskSources', null);
}

const teamOf = (source: string, scopeId: string) =>
  source === 'linear' && [linearTeam.id, linearTeam.key].includes(scopeId)
    ? linearTeam
    : fail('tasks.external_not_found');

export const sourceHandlers: WorkHandlers = {
  'taskSources.list': (_input, ctx) => ctx.state.work.links.map((link) => view(ctx, link)),
  'taskSources.scopes': ({ source, accountId }, ctx) => {
    trackerAccount(ctx, source, accountId);
    return source === 'linear' ? [{ ...linearTeam }] : [];
  },
  'taskSources.preview': ({ source, accountId, scopeId }, ctx) => {
    trackerAccount(ctx, source, accountId);
    teamOf(source, scopeId);
    return teamPreview(ctx.state.work, hasApi(ctx, { source, accountId }));
  },
  'taskSources.create': command('taskSources.create', (input, ctx) => {
    const { work } = ctx.state;
    const { source, accountId, importMode } = input;
    trackerAccount(ctx, source, accountId);
    const team = teamOf(source, input.scopeId);
    if (work.links.some((link) => link.accountId === accountId && link.scopeId === team.id))
      fail('tasks.source_exists');
    check(ctx, input, input);
    if (work.links.length >= LINKS) fail('tasks.source_limit');
    const at = ctx.kernel.iso();
    const link: TaskSourceLink = {
      id: ctx.kernel.newId('tsl'),
      source,
      accountId: accountId as TaskSourceLink['accountId'],
      scopeKind: source === 'linear' ? 'linear-team' : 'jira-project',
      scopeId: team.id,
      scopeName: team.name,
      transport: hasApi(ctx, input) ? 'api' : 'mcp',
      importMode,
      filter: input.filter?.trim() ?? '',
      twoWay: false,
      pushAgentComments: false,
      pushAgentText: false,
      assignUpstream: false,
      stateMap: (input.stateMap as TaskSourceLink['stateMap'] | undefined) ?? defaultStateMap(work),
      assigneeMap: (input.assigneeMap ?? {}) as TaskSourceLink['assigneeMap'],
      defaultAssigneeAgentId: (input.defaultAssigneeAgentId ??
        null) as TaskSourceLink['defaultAssigneeAgentId'],
      state: 'active',
      pendingPushes: 0,
      conflicts: 0,
      lastSyncedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    work.links.push(link);
    return changed(ctx, link);
  }),
  'taskSources.update': command('taskSources.update', ({ id, patch }, ctx) => {
    const link = linkOf(ctx, id);
    check(ctx, link, patch);
    const { paused, ...fields } = patch;
    const given = Object.entries(fields).filter(([, value]) => value !== undefined);
    Object.assign(link, Object.fromEntries(given));
    link.filter = link.filter.trim();
    if (paused === true) Object.assign(link, { state: 'paused', pausedReason: 'user' });
    if (paused === false && link.state === 'paused') {
      link.state = 'active';
      delete link.pausedReason;
    }
    return changed(ctx, link);
  }),
  'taskSources.setTwoWay': command('taskSources.setTwoWay', (input, ctx) => {
    const link = linkOf(ctx, input.id);
    const text = input.pushAgentText ?? link.pushAgentText;
    const risks = (input.enabled && !link.twoWay) || (text && !link.pushAgentText);
    if (risks && input.acknowledge !== true) fail('rpc.invalid_input', 'acknowledge');
    if (input.enabled && !hasApi(ctx, link)) fail('tasks.transport_read_only');
    if (!input.enabled && link.twoWay) drop(ctx, link.id, false);
    Object.assign(link, {
      twoWay: input.enabled,
      ...(input.enabled ? { transport: 'api' } : {}),
      pushAgentComments: input.pushAgentComments ?? link.pushAgentComments,
      pushAgentText: text,
    });
    return changed(ctx, link);
  }),
  'taskSources.remove': command('taskSources.remove', ({ id }, ctx) => {
    linkOf(ctx, id);
    removeLinks(ctx, (link) => link.id === id);
    return { ok: true as const };
  }),
  'taskSources.syncNow': command('taskSources.syncNow', ({ id }, ctx) => {
    const link = linkOf(ctx, id);
    link.lastSyncedAt = ctx.kernel.iso();
    ctx.kernel.change('taskSources', null);
    return { ok: true as const };
  }),
};
