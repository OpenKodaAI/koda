import type { ConflictAccessRow } from '@koda/contracts/work-meta';
import type { StoredEvent, WorkEvents, WriteTx } from '../../db';
import { trackerLabels, type TaskFacets } from '../board';
import type { LinkInterest } from '../intake';
import type { TaskSyncDeps, SyncCtx } from './context';
import { syncHooks } from './capture';
import { createDrain } from './drain';
import { externalFacets } from './facets';
import { agreedOf } from './fields';
import { createInbound } from './inbound';
import { createJobs, hasJob, jobId } from './jobs';
import { removeLink, unlinkTask } from './lifecycle';
import { linkStore } from './links';
import { createNotes } from './notes';
import { outboxStore } from './outbox';
import { schemaGuard } from './read';
import { createRefresh } from './refresh';
import { resolver } from './resolve';
import { sourceServices, type SourceServices } from './service';
import { createWorker } from './worker';

/** `core/work/sources`: tasks that live in Linear or Jira as well (L17 §5.10). */
export type { RemovedLink, SyncAccount, TaskSyncDeps } from './context';
export { heldPushes } from './facets';
export { jiraDirectory } from './jira-directory';
export { jiraMcp } from './jira-mcp';
export { linearDirectory } from './linear-directory';
export { linearMcp } from './linear-mcp';
export type { McpRead } from './mcp-answer';
export type * from './ports';

export interface TaskSync {
  services: SourceServices;
  facets: TaskFacets;
  /** The teams and projects that the intake watches for links and single issues (L18 §5.7.2). */
  interests(): LinkInterest[];
  /** Changes of this resource were not told: its first poll, or the tracker forgot them. */
  missed(tx: WriteTx, resource: { source: string; accountId: string; resource: string }): void;
  /** Registers the consumer `task-sync`. */
  follow(events: WorkEvents): void;
  /** Before the row of the account goes, in the same transaction (L16 §5.7 step 4). */
  onAccountRemoving(tx: WriteTx, accountId: string): void;
  /** The status or a credential of an account changed. */
  accountsChanged(): void;
  /** The kill switch was pulled or released. */
  switched(): void;
  /** What `tasks.resolveConflict` asks before it decides who may call it. */
  conflictHeld(input: { id: string; field: string }): ConflictAccessRow;
  /** "Sync now" of the status bar, by `sync_jobs.id` (L22 §5.6). */
  runNow(ids?: readonly string[]): { started: number };
  start(): void;
  stop(): Promise<void>;
  /** Resolves when nothing is being read or sent. For tests. */
  idle(): Promise<void>;
}

const CHANGED = 'issue.changed';

export function createTaskSync(deps: TaskSyncDeps): TaskSync {
  const ctx: SyncCtx = {
    ...deps,
    links: linkStore(deps.db),
    outbox: outboxStore(deps.db),
    normalize: trackerLabels,
    wake: (accountId) => worker.wake(accountId),
  };
  const jobs = createJobs(ctx);
  const notes = createNotes(ctx);
  const inbound = createInbound({ ctx, notes, schema: schemaGuard(ctx) });
  const drain = createDrain(ctx, inbound);
  const refresh = createRefresh(ctx, inbound);
  const worker = createWorker({ ctx, jobs, notes, inbound, drain, refresh });

  function runNow(ids?: readonly string[]): { started: number } {
    const asked = ctx.links
      .all()
      .filter((link) => link.state === 'active' && (ids?.includes(jobId(link.id)) ?? true));
    // A limit that the tracker set still holds.
    const free = asked.filter((link) => !worker.limited(link.account_id));
    const oneWay = free.filter((link) => !hasJob(link));
    if (oneWay.length > 0 && ids !== undefined)
      ctx.db.write((tx) => {
        for (const link of oneWay) notes.readAgain(tx, link.account_id, [link.id]);
      });
    for (const link of free) worker.hurry(link);
    for (const accountId of new Set(free.map((link) => link.account_id))) worker.wake(accountId);
    return { started: free.filter(hasJob).length };
  }

  function note(event: StoredEvent<'integration.event_received'>, tx: WriteTx): void {
    const { source, accountId, name, fields, resource } = event.payload;
    if (name !== CHANGED || (source !== 'linear' && source !== 'jira') || !accountId) return;
    const { issue, created } = fields;
    if (typeof issue !== 'string') return;
    const at = typeof created === 'string' ? Date.parse(created) : NaN;
    notes.issue(tx, accountId, {
      id: issue,
      scope: resource.slice(resource.indexOf(':') + 1),
      created: Number.isFinite(at) ? at : null,
    });
    tx.afterCommit(() => worker.wake(accountId));
  }

  const resourceOf = (source: 'linear' | 'jira', scope: string) =>
    `${source === 'linear' ? 'linear-team' : 'jira-project'}:${scope}`;

  deps.board.attachSync(syncHooks(ctx));
  return {
    services: sourceServices({ ctx, jobs, notes, resolve: resolver(ctx, notes), runNow }),
    facets: externalFacets(ctx),
    interests() {
      const usable = (id: string) => deps.accounts.hasApi(id);
      const links = ctx.links.all();
      const found: LinkInterest[] = links
        .filter((link) => link.state === 'active' && usable(link.account_id))
        .map((link) => ({
          source: link.source,
          accountId: link.account_id,
          resource: resourceOf(link.source, link.scope_id),
          linkId: link.id,
          events: [CHANGED],
        }));
      for (const { id: accountId, integrationId: source } of deps.accounts.list()) {
        if ((source !== 'linear' && source !== 'jira') || !usable(accountId)) continue;
        const scopes = deps.board.reads.external
          .single(source, accountId)
          .flatMap((task) => agreedOf(task.external_hashes).scope ?? []);
        for (const scope of new Set(scopes))
          found.push({
            source,
            accountId,
            resource: resourceOf(source, scope),
            linkId: null,
            events: [CHANGED],
          });
      }
      return found;
    },
    missed(tx, { source, accountId, resource }) {
      const links = ctx.links
        .all()
        .filter(
          (link) =>
            link.account_id === accountId &&
            link.state === 'active' &&
            resourceOf(link.source, link.scope_id) === resource,
        );
      const single =
        (source === 'linear' || source === 'jira') &&
        deps.board.reads.external.single(source, accountId).length > 0;
      if (links.length === 0 && !single) return;
      notes.readAgain(
        tx,
        accountId,
        links.map(({ id }) => id),
        single,
      );
      tx.afterCommit(() => worker.wake(accountId));
    },
    follow(events) {
      events.consume({
        name: 'task-sync',
        events: ['integration.event_received'],
        handle: (event, tx) => note(event, tx),
        rebuild(tx) {
          for (const id of new Set(ctx.links.all().map((link) => link.account_id)))
            notes.all(tx, id);
          tx.afterCommit(() => worker.wakeAll());
        },
      });
    },
    onAccountRemoving(tx, accountId) {
      for (const link of ctx.links.all())
        if (link.account_id === accountId)
          removeLink(ctx, tx, jobs, link, { reason: 'account', principal: 'system' });
      for (const task of deps.board.reads.external.ofAccount(accountId))
        unlinkTask(ctx, tx, task.id, false);
    },
    accountsChanged: () => worker.wakeAll(),
    switched: () => worker.wakeAll(),
    conflictHeld: ({ id, field }) => ({ held: ctx.outbox.hold(id, field) !== undefined }),
    runNow,
    start: () => worker.start(),
    stop: () => worker.stop(),
    idle: () => worker.idle(),
  };
}
