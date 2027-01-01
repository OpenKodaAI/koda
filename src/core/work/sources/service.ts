import type { TaskSourcePreview } from '@koda/contracts/entities/task-sync';
import { TASK_SOURCE_LIMITS } from '@koda/contracts/entities/task-sync';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { statesInOrder } from '../board';
import { adopt, reattach } from './attach';
import { linkChanged, publishLink, setLinkState, type SyncCtx } from './context';
import { holdWaiting } from './holds';
import { alreadyImported, createImported, isOfSite } from './import';
import { jobId, type Jobs } from './jobs';
import { dropAll, removeLink, unlinkTask } from './lifecycle';
import type { LinkChange, LinkRow, StateMapInput } from './links';
import { defaultStateMap } from './mapping';
import type { NoteStore } from './notes';
import { keyIn } from './parse';
import type { LinkedSource, UpstreamScope } from './ports';
import { directoryOf, keepSite, requireAccount, selfFor, siteOf } from './read';
import type { Resolver } from './resolve';
import { keepLabels } from './self';

/** `taskSources.*` and the `tasks.*` commands about issues elsewhere (L17 §3.2). */

const FOUND = 50;
const NAME = 300;

type TaskCommands = Required<
  Pick<
    NonNullable<WorkServices['tasks']>,
    'searchExternal' | 'importExternal' | 'unlinkExternal' | 'resolvePush' | 'resolveConflict'
  >
>;
export interface SourceServices {
  tasks: TaskCommands;
  taskSources: Required<NonNullable<WorkServices['taskSources']>>;
}

const never = () => new AbortController().signal;
const invalid = (detail: string) => new KodaError('rpc.invalid_input', { detail });

export function sourceServices(deps: {
  ctx: SyncCtx;
  jobs: Jobs;
  notes: NoteStore;
  resolve: Resolver;
  runNow(ids: readonly string[]): { started: number };
}): SourceServices {
  const { ctx, jobs, notes, resolve } = deps;
  const done = <T>(value: T) => ({ value, changeSeq: ctx.feed.head() });
  const task = (id: string) => done(ctx.board.reads.detail(id));

  function requireAgent(id: string): void {
    const agent = ctx.agents.get(id);
    if (!agent) throw new KodaError('tasks.agent_not_found');
    if (agent.archived) throw new KodaError('agent.archived');
  }

  async function requireScope(
    source: LinkedSource,
    accountId: string,
    scopeId: string,
    signal: AbortSignal,
  ): Promise<UpstreamScope> {
    requireAccount(ctx, source, accountId);
    const scope = await directoryOf(ctx, source, accountId).scope(accountId, scopeId, signal);
    if (!scope) throw new KodaError('tasks.external_not_found');
    return scope;
  }

  const defaults = (source: LinkedSource, scope: UpstreamScope) =>
    defaultStateMap(
      source,
      scope.states.slice(0, TASK_SOURCE_LIMITS.upstreamStates),
      statesInOrder(ctx.db),
    );

  function checkMap({ in: inbound, out }: StateMapInput): void {
    const known = new Set(statesInOrder(ctx.db).map(({ id }) => id));
    const named = [...Object.values(inbound), ...Object.keys(out)];
    if (named.some((id) => !known.has(id))) throw new KodaError('tasks.invalid_state');
  }

  /** What `create` and `update` both check before they write. */
  async function check(
    at: { source: LinkedSource; accountId: string; scopeId: string },
    input: {
      importMode?: 'manual' | 'auto' | undefined;
      filter?: string | undefined;
      stateMap?: StateMapInput | undefined;
      assigneeMap?: Readonly<Record<string, string>> | undefined;
      defaultAssigneeAgentId?: string | null | undefined;
    },
    signal: AbortSignal,
  ): Promise<void> {
    if (input.importMode === 'auto' && !ctx.accounts.hasApi(at.accountId))
      throw new KodaError('integrations.api_credential_required');
    if (input.stateMap) checkMap(input.stateMap);
    for (const agent of Object.values(input.assigneeMap ?? {})) requireAgent(agent);
    if (input.defaultAssigneeAgentId) requireAgent(input.defaultAssigneeAgentId);
    if (input.filter?.trim())
      await directoryOf(ctx, at.source, at.accountId).checkFilter(
        at.accountId,
        at.scopeId,
        input.filter,
        signal,
      );
  }

  const taskSources: SourceServices['taskSources'] = {
    list: () => ctx.links.all().map((link) => ctx.links.view(link)),

    async scopes({ source, accountId }, caller) {
      requireAccount(ctx, source, accountId);
      const limit = TASK_SOURCE_LIMITS.scopes;
      const directory = directoryOf(ctx, source, accountId);
      const found = await directory.scopes(accountId, limit, caller.signal ?? never());
      return found
        .slice(0, limit)
        .map(({ id, key, name }) => ({ id, key, name: name.slice(0, NAME) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async preview({ source, accountId, scopeId }, caller) {
      const scope = await requireScope(source, accountId, scopeId, caller.signal ?? never());
      const api = ctx.accounts.hasApi(accountId);
      const preview: TaskSourcePreview = {
        scopeName: scope.name.slice(0, NAME),
        upstreamStates: scope.states
          .slice(0, TASK_SOURCE_LIMITS.upstreamStates)
          .map(({ id, name, type }) => ({
            id,
            name: name.slice(0, NAME),
            type: type.slice(0, NAME),
          })),
        users: scope.users
          .slice(0, TASK_SOURCE_LIMITS.upstreamUsers)
          .map(({ id, name }) => ({ id, name: name.slice(0, NAME) })),
        defaultStateMap: defaults(source, scope),
        transport: api ? 'api' : 'mcp',
        ...(api ? {} : { needs: 'api-credential' as const }),
      };
      return preview;
    },

    async create(input, caller) {
      const { source, accountId } = input;
      const signal = caller.signal ?? never();
      const scope = await requireScope(source, accountId, input.scopeId, signal);
      const once = () => {
        if (ctx.links.inScope(source, accountId, scope.id))
          throw new KodaError('tasks.source_exists');
      };
      once();
      await check({ source, accountId, scopeId: scope.id }, input, signal);
      const { siteId } = await selfFor(ctx, source, accountId, signal);
      const api = ctx.accounts.hasApi(accountId);
      return ctx.db.write((tx) => {
        once();
        requireAccount(ctx, source, accountId);
        const id = ctx.ids.next('tsl');
        ctx.links.insert(tx, {
          id,
          source,
          accountId,
          scopeId: scope.id,
          scopeName: scope.name,
          transport: api ? 'api' : 'mcp',
          importMode: input.importMode,
          filter: input.filter?.trim() ?? '',
          stateMap: input.stateMap ?? defaults(source, scope),
          assigneeMap: input.assigneeMap ?? {},
          defaultAssignee: input.defaultAssigneeAgentId ?? null,
          now: ctx.clock.now(),
        });
        const link = ctx.links.require(id);
        keepSite(ctx, tx, id, api ? siteId : null);
        adopt(ctx, tx, notes, link, siteId);
        jobs.fit(tx, link);
        linkChanged(ctx, tx, link);
        publishLink(ctx, tx, link, 'active', null, caller.principal);
        tx.afterCommit(() => ctx.wake(accountId));
        return done(ctx.links.view(link));
      });
    },

    async update({ id, patch }, caller) {
      const link = ctx.links.require(id);
      const at = { source: link.source, accountId: link.account_id, scopeId: link.scope_id };
      await check(at, patch, caller.signal ?? never());
      return ctx.db.write((tx) => {
        const now = ctx.links.require(id);
        const change: LinkChange = {
          ...(patch.importMode === undefined ? {} : { import_mode: patch.importMode }),
          ...(patch.filter === undefined ? {} : { filter: patch.filter.trim() }),
          ...(patch.stateMap === undefined ? {} : { state_map: JSON.stringify(patch.stateMap) }),
          ...(patch.assigneeMap === undefined
            ? {}
            : { assignee_map: JSON.stringify(patch.assigneeMap) }),
          ...(patch.defaultAssigneeAgentId === undefined
            ? {}
            : { default_assignee_agent_id: patch.defaultAssigneeAgentId }),
          ...(patch.assignUpstream === undefined
            ? {}
            : { assign_upstream: Number(patch.assignUpstream) }),
        };
        // The time of a lost connection stays: the 30 days of its values run from it.
        const stamp = now.state === 'disconnected' ? {} : { updated_at: ctx.clock.now() };
        ctx.links.change(tx, id, { ...change, ...stamp });
        if (patch.paused === true) setLinkState(ctx, tx, now, 'paused', 'user', caller.principal);
        if (patch.paused === false && now.state === 'paused') resume(tx, now, caller.principal);
        linkChanged(ctx, tx, now);
        tx.afterCommit(() => ctx.wake(now.account_id));
        return done(ctx.links.view(ctx.links.require(id)));
      });
    },

    async setTwoWay(input, caller) {
      const link = ctx.links.require(input.id);
      const { source, account_id: accountId } = link;
      const signal = caller.signal ?? never();
      const text = input.pushAgentText ?? link.push_agent_text;
      const risks = (input.enabled && !link.two_way) || (text && !link.push_agent_text);
      if (risks && input.acknowledge !== true) throw invalid('acknowledge');
      let labels: readonly string[] | undefined;
      if (input.enabled) {
        if (!ctx.accounts.hasApi(accountId)) throw new KodaError('tasks.transport_read_only');
        requireAccount(ctx, source, accountId);
        ctx.accounts.requireWrite(accountId);
        await selfFor(ctx, source, accountId, signal);
        labels = await directoryOf(ctx, source, accountId).write?.labels(
          accountId,
          link.scope_id,
          signal,
        );
      }
      return ctx.db.write((tx) => {
        const now = ctx.links.require(input.id);
        ctx.links.change(tx, now.id, {
          two_way: Number(input.enabled),
          ...(input.enabled ? { transport: 'api' as const } : {}),
          ...(input.enabled && !now.two_way ? { two_way_ack_at: ctx.clock.now() } : {}),
          push_agent_comments: Number(input.pushAgentComments ?? now.push_agent_comments),
          push_agent_text: Number(text),
          ...(now.state === 'disconnected' ? {} : { updated_at: ctx.clock.now() }),
        });
        if (labels) keepLabels(ctx, tx, now.id, ctx.normalize(labels));
        if (!input.enabled && now.two_way) dropAll(ctx, tx, now.id);
        const next = ctx.links.require(now.id);
        holdWaiting(ctx, tx, next);
        jobs.fit(tx, next);
        linkChanged(ctx, tx, next);
        tx.afterCommit(() => ctx.wake(accountId));
        return done(ctx.links.view(next));
      });
    },

    remove({ id }, caller) {
      return ctx.db.write((tx) => {
        const link = ctx.links.require(id);
        removeLink(ctx, tx, jobs, link, { reason: 'user', principal: caller.principal });
        tx.afterCommit(() => ctx.wake(link.account_id));
        return done({ ok: true as const });
      });
    },

    syncNow({ id }) {
      ctx.links.require(id);
      deps.runNow([jobId(id)]);
      return done({ ok: true as const });
    },
  };

  /** Everything of the link is read again: its poll did not run while it was paused. */
  function resume(tx: WriteTx, link: LinkRow, principal: Parameters<typeof setLinkState>[5]): void {
    if (ctx.accounts.get(link.account_id)?.status !== 'connected') {
      setLinkState(ctx, tx, link, 'disconnected', 'account', principal);
      return;
    }
    if (siteOf(ctx, link.id) === undefined && ctx.accounts.hasApi(link.account_id)) {
      const site = directoryOf(ctx, link.source, link.account_id).site?.(link.account_id);
      if (site !== undefined) keepSite(ctx, tx, link.id, site);
    }
    setLinkState(ctx, tx, link, 'active', null, principal);
    notes.readAgain(tx, link.account_id, [link.id]);
  }

  const tasks: TaskCommands = {
    async searchExternal({ source, accountId, query, scopeId }, caller) {
      requireAccount(ctx, source, accountId);
      const input = { text: query, scopeId, limit: FOUND };
      const directory = directoryOf(ctx, source, accountId);
      const found = await directory.find(accountId, input, caller.signal ?? never());
      return found.slice(0, FOUND).map(({ ref, key, title, url, state }) => {
        const known = ctx.board.reads.external.of(source, accountId, { ref, key });
        return {
          ref,
          key,
          title: title.slice(0, 1_000),
          url,
          state: state.slice(0, NAME),
          imported: (known?.external_account_id == null ? null : known.id) as
            `tsk_${string}` | null,
        };
      });
    },

    async importExternal({ source, accountId, ref, assigneeAgentId, linkId }, caller) {
      const asked = linkId === undefined ? undefined : ctx.links.require(linkId);
      if (asked && (asked.source !== source || asked.account_id !== accountId))
        throw invalid('linkId');
      requireAccount(ctx, source, accountId);
      if (assigneeAgentId !== undefined) requireAgent(assigneeAgentId);
      const parts = ref.startsWith(`${source}:`) ? ref.split(':')[2] : undefined;
      const id = parts ?? keyIn(ref) ?? (/^[\w-]{1,64}$/.test(ref) ? ref : undefined);
      if (id === undefined) throw new KodaError('tasks.external_not_found');
      const signal = caller.signal ?? never();
      const directory = directoryOf(ctx, source, accountId);
      const issue = await directory.read(accountId, id, signal);
      if (!issue || issue.gone || !isOfSite(ref, issue))
        throw new KodaError('tasks.external_not_found');
      if (parts !== undefined && issue.ref !== ref) throw new KodaError('tasks.external_not_found');
      await selfFor(ctx, source, accountId, signal);
      return ctx.db.write((tx) => {
        requireAccount(ctx, source, accountId);
        const known = ctx.board.reads.external.of(source, accountId, issue);
        // A task whose link or account is gone comes back. Every other one is here already.
        if (known && known.external_account_id !== null) throw alreadyImported(known);
        const link = ctx.links.inScope(source, accountId, issue.scopeId) ?? null;
        if (asked && link?.id !== asked.id) throw invalid('linkId');
        if (known) reattach(ctx, tx, known, { accountId, link, issue });
        const row =
          known ??
          createImported(ctx, tx, {
            source,
            accountId,
            link,
            issue,
            assignee: assigneeAgentId,
          });
        // The intake watches the team or project of a single issue as well.
        if (!link) {
          ctx.feed.append(tx, [{ topic: 'taskSources', entityId: null, op: 'upsert' }]);
          tx.afterCommit(() => ctx.wake(accountId));
        }
        return task(row.id);
      });
    },

    unlinkExternal({ id }) {
      return ctx.db.write((tx) => {
        const row = ctx.board.reads.find(id);
        if (!row) throw new KodaError('tasks.not_found');
        if (row.source === 'koda') throw new KodaError('tasks.not_external');
        unlinkTask(ctx, tx, id, true);
        ctx.feed.append(tx, [
          { topic: 'taskSources', entityId: row.external_link_id, op: 'upsert' },
        ]);
        return task(id);
      });
    },

    resolvePush: (input, caller) =>
      ctx.db.write((tx) => {
        resolve.push(tx, input, caller.principal);
        return task(input.id);
      }),
    resolveConflict: (input, caller) =>
      ctx.db.write((tx) => {
        resolve.conflict(tx, input, caller.principal);
        return task(input.id);
      }),
  };

  return { tasks, taskSources };
}
