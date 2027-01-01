import * as z from 'zod';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { ConflictAccessRow } from '@koda/contracts/work-meta';
import type { InboxService } from '../../inbox';
import { trackerHttp } from '../../integrations';
import type { McpPort } from '../../mcp';
import { resolveZone } from '../../usage';
import {
  createTaskSync,
  jiraDirectory,
  jiraMcp,
  linearDirectory,
  linearMcp,
  type McpRead,
  type RemovedLink,
  type TaskSync,
} from '../../work/sources';
import type { buildEventSources } from './m7-events';
import type { Tasks } from './m7-tasks';
import type { Kernel } from './types';

/** The task sync over the rest of the Core (L17 §5.10). */

const NAMES = { linear: 'Linear', jira: 'Jira' } as const;
const ConflictInput = z.object({ id: z.string(), field: z.string() });

export function buildTaskSync(
  k: Kernel,
  deps: {
    tasks: Pick<Tasks, 'board' | 'events'>;
    events: Pick<ReturnType<typeof buildEventSources>, 'access' | 'accounts'>;
    mcp: Pick<McpPort, 'callInternal'>;
    killSwitch: { isEngaged(): boolean; subscribe(listener: () => void): () => unknown };
    inbox: InboxService;
  },
) {
  const { access, accounts } = deps.events;
  const http = trackerHttp(access);
  const read: McpRead = (integrationAccountId, tool, args, signal) =>
    deps.mcp.callInternal({ integrationAccountId, tool, args, purpose: 'task-sync', signal });
  const agent = k.db.conn.prepare<[string], { name: string; state: string }>(
    "select name, state from agents where id = ? and state <> 'deleting'",
  );
  const sync = createTaskSync({
    db: k.db,
    clock: k.clock,
    ids: k.ids,
    feed: k.feed,
    publisher: { events: k.events, domainBus: k.domainBus },
    logger: k.logger.child({ module: 'task-sync' }),
    meta: k.meta,
    board: deps.tasks.board,
    directories: {
      linear: { api: linearDirectory(http), mcp: linearMcp(read) },
      jira: { api: jiraDirectory(http), mcp: jiraMcp(read) },
    },
    accounts: {
      get: accounts.get,
      list: accounts.list,
      hasApi: accounts.hasApi,
      credential: accounts.credential,
      // Neither tracker says beforehand what a key may write. The first refusal does (R4284).
      requireWrite: () => undefined,
    },
    agents: {
      get(id) {
        const row = agent.get(id);
        return row && { name: row.name, archived: row.state === 'archived' };
      },
    },
    zone() {
      const value = k.settings.get('timezone');
      return resolveZone(typeof value === 'string' ? value : 'auto', k.clock.zone());
    },
    stopped: () => deps.killSwitch.isEngaged(),
    notify: {
      removed: (tx, link: RemovedLink) =>
        void deps.inbox.add(
          {
            kind: 'notice',
            titleKey: 'inbox.task_source_removed',
            titleParams: {
              source: NAMES[link.source],
              scope: link.scopeName,
              count: link.unsent,
            },
            href: '/settings/tasks',
            // It takes the place of the item that said the account had stopped.
            coalesceKey: `task-source:${link.linkId}`,
            eventSeq: 0,
            at: k.clock.now(),
          },
          tx,
        ),
    },
  });
  sync.follow(deps.tasks.events);

  // The state and the credentials of an account say so in the feed.
  const ofAccount = k.db.conn.prepare<[number]>(
    `select 1 from change_feed where change_seq > ?
      and topic in ('integration', 'integrations') limit 1`,
  );
  let head = k.feed.head();
  const off = [
    k.bus.on('feed.appended', (event) => {
      const prior = head;
      head = event.head;
      if (ofAccount.get(prior)) sync.accountsChanged();
    }),
    deps.killSwitch.subscribe(sync.switched),
    k.bus.on('power.resumed', sync.accountsChanged),
  ];
  return {
    ...sync,
    /** `accessLoader` of `tasks.resolveConflict`. */
    accessRow(input: unknown): ConflictAccessRow | undefined {
      const parsed = ConflictInput.safeParse(input);
      return parsed.success ? sync.conflictHeld(parsed.data) : undefined;
    },
    async stop() {
      for (const end of off.splice(0)) end();
      await sync.stop();
    },
  };
}

/** `tasks.*` and `taskSources.*` with what the trackers serve. */
export const withTaskSync = (
  services: Tasks['services'],
  { services: { tasks, taskSources } }: Pick<TaskSync, 'services'>,
): WorkServices => ({ ...services, tasks: { ...services.tasks, ...tasks }, taskSources });
