import type { TaskPriority } from '@koda/contracts/entities/tasks';
import { createKernelMeta } from '../../db';
import type { FakeClock, Logger } from '../../kernel';
// The sync is only worth testing over the real board, whose fixture is no part of its API.
// eslint-disable-next-line boundaries/dependencies -- a test helper, used by the tests of this folder
import { boardFixture, USER, type BoardParts } from '../board/testing';
import type { RunFacts } from '../board';
import type { RemovedLink, SyncAccount, TaskSyncDeps } from './context';
import { createTaskSync } from './index';
import type {
  LinkedSource,
  SourceDirectory,
  UpstreamComment,
  UpstreamIssue,
  UpstreamScope,
  UpstreamValue,
} from './ports';

/** The task sync over a real board and a tracker in memory. */

export const TEAM = 'team-1';
export const SITE = 'org-1';

type Op =
  'self' | 'scopes' | 'scope' | 'read' | 'find' | 'change' | 'comment' | 'findComment' | 'labels';
type Fault = { op: Op; when: 'before' | 'after'; error: Error; times: number };

const STATES = [
  { id: 'st-backlog', name: 'Backlog', type: 'backlog' },
  { id: 'st-todo', name: 'Todo', type: 'unstarted' },
  { id: 'st-doing', name: 'In Progress', type: 'started' },
  { id: 'st-review', name: 'In Review', type: 'started' },
  { id: 'st-done', name: 'Done', type: 'completed' },
  { id: 'st-canceled', name: 'Canceled', type: 'canceled' },
];

type Stored = { -readonly [K in keyof UpstreamIssue]: UpstreamIssue[K] };

/** A tracker that keeps issues, takes changes, and can fail before or after it took one. */
export class FakeTracker {
  readonly issues = new Map<string, Stored>();
  readonly calls: { op: Op; detail: unknown }[] = [];
  readonly scopes = new Map<string, UpstreamScope>([
    [TEAM, { id: TEAM, name: 'Web', states: STATES, users: [{ id: 'u-ann', name: 'Ann' }] }],
  ]);
  knownLabels: string[] = ['Bug', 'Docs'];
  site = SITE;
  me = { id: 'u-me', name: 'Owner' };
  /** Called at the moment a request starts. */
  on: ((op: Op) => void | Promise<void>) | undefined;
  private faults: Fault[] = [];

  constructor(
    private readonly now: () => number,
    readonly source: LinkedSource = 'linear',
  ) {}

  /** The next `times` requests of this kind fail, before or after they took effect. */
  fail(op: Op, error: Error, when: 'before' | 'after' = 'before', times = 1): void {
    this.faults.push({ op, error, when, times });
  }
  heal(): void {
    this.faults = [];
  }
  count = (op: Op) => this.calls.filter((call) => call.op === op).length;

  add(id: string, more: Partial<UpstreamIssue> = {}): Stored {
    const number = id.replace(/\D/g, '');
    const issue: Stored = {
      id,
      ref: `${this.source}:${this.site}:${id}`,
      key: `ENG-${number}`,
      url: `https://linear.app/acme/issue/ENG-${number}`,
      scopeId: TEAM,
      title: `Issue ${number}`,
      description: 'As reported',
      state: { id: 'st-todo', name: 'Todo', type: 'unstarted' },
      priority: 'none',
      labels: [],
      due: null,
      assignee: null,
      createdAt: this.now(),
      updatedAt: this.now(),
      times: {},
      gone: false,
      comments: [],
      ...more,
    };
    this.issues.set(id, issue);
    return issue;
  }
  /** Somebody changes the issue there. */
  edit(id: string, change: Partial<UpstreamIssue>, at = this.now()): Stored {
    const issue = this.require(id);
    Object.assign(issue, change, { updatedAt: at });
    return issue;
  }
  move(id: string, state: string, at = this.now()): void {
    const found = STATES.find((candidate) => candidate.id === state);
    if (!found) throw new Error(`no state ${state}`);
    this.edit(id, { state: found, times: { ...this.require(id).times, state: at } }, at);
  }
  say(id: string, comment: Partial<UpstreamComment> & { id: string; text: string }): void {
    const { comments } = this.require(id);
    this.edit(id, { comments: [...comments, { author: 'Ann', at: this.now(), ...comment }] });
  }
  require(id: string): Stored {
    const issue = this.issues.get(id);
    if (!issue) throw new Error(`no issue ${id}`);
    return issue;
  }

  private async run<T>(op: Op, detail: unknown, work: () => T): Promise<T> {
    this.calls.push({ op, detail });
    await this.on?.(op);
    const fault = this.faults.find((candidate) => candidate.op === op && candidate.times > 0);
    if (fault) fault.times -= 1;
    if (fault?.when === 'before') throw fault.error;
    const result = work();
    if (fault) throw fault.error;
    return structuredClone(result);
  }

  private take(id: string, change: UpstreamValue): null {
    const issue = this.require(id);
    const at = this.now();
    const times = { ...issue.times, [change.field]: at };
    switch (change.field) {
      case 'title':
      case 'description':
        this.edit(id, { [change.field]: change.value, times });
        break;
      case 'state':
        this.move(id, change.value);
        break;
      case 'assignee':
        this.edit(id, { assignee: { id: change.value, name: change.value }, times });
        break;
      case 'priority':
        this.edit(id, { priority: change.value, times });
        break;
      case 'due':
        this.edit(id, { due: change.value, times });
        break;
      case 'labels':
        this.edit(id, {
          labels: [
            ...issue.labels.filter((name) => !change.remove.includes(name.toLowerCase())),
            ...change.add,
          ],
          times,
        });
    }
    return null;
  }

  directory(canWrite = true): SourceDirectory {
    const directory: SourceDirectory = {
      self: () => this.run('self', null, () => ({ ...this.me, siteId: this.site })),
      scopes: (_account, limit) =>
        this.run('scopes', limit, () =>
          [...this.scopes.values()].map(({ id, name }) => ({ id, name, key: null })),
        ),
      scope: (_account, id) => this.run('scope', id, () => this.scopes.get(id) ?? null),
      read: (_account, id) =>
        this.run('read', id, () => {
          const found = [...this.issues.values()].find((issue) =>
            [issue.id, issue.key].includes(id),
          );
          return found ?? null;
        }),
      find: (_account, query) =>
        this.run('find', query, () =>
          [...this.issues.values()]
            .reverse()
            .slice(0, query.limit)
            .map(({ id, ref, key, title, url, state }) => ({
              id,
              ref,
              key,
              title,
              url,
              state: state.name,
            })),
        ),
      checkFilter: () => Promise.resolve(),
      matches: (_account, issue, filter) =>
        Promise.resolve(filter === '' || issue.labels.includes(filter)),
    };
    if (!canWrite) return directory;
    return {
      ...directory,
      write: {
        change: (_account, issue, change) =>
          this.run('change', { issue: issue.id, ...change }, () => this.take(issue.id, change)),
        comment: (_account, { issueId, text, marker }) =>
          this.run('comment', { issueId, text }, () => {
            this.say(issueId, { id: marker, text, marker, author: this.me.name });
            return marker;
          }),
        findComment: (_account, { issueId, marker }) =>
          this.run(
            'findComment',
            marker,
            () => this.require(issueId).comments.find((c) => c.marker === marker)?.id ?? null,
          ),
        labels: () => this.run('labels', null, () => this.knownLabels),
      },
    };
  }
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((done) => setImmediate(done));
};

export { USER };
/** What `migratedTestDb` gives. */
interface SyncParts extends BoardParts {
  clock: FakeClock;
  logger: Logger;
}

export function syncFixture(
  t: SyncParts,
  { linearMcp, ...overrides }: Partial<TaskSyncDeps> & { linearMcp?: SourceDirectory } = {},
) {
  const b = boardFixture(t, { facets: { of: (...asked) => sync.facets.of(...asked) } });
  const tracker = new FakeTracker(() => t.clock.now());
  const accounts: (SyncAccount & { api: boolean; canWrite: boolean; credential?: string })[] = [];
  const removed: RemovedLink[] = [];
  const flags = { stopped: false };
  const find = (id: string) => accounts.find((account) => account.id === id);
  const deps: TaskSyncDeps = {
    db: t.db,
    clock: t.clock,
    ids: t.ids,
    feed: t.feed,
    publisher: b.publisher,
    logger: t.logger,
    meta: createKernelMeta(t),
    board: b.board,
    directories: {
      linear: { api: tracker.directory(), mcp: linearMcp ?? tracker.directory(false) },
      jira: { api: tracker.directory(), mcp: tracker.directory(false) },
    },
    accounts: {
      get: find,
      list: () => accounts,
      hasApi: (id) => find(id)?.api === true,
      credential: (id) => (find(id)?.api ? (find(id)?.credential ?? 'first') : null),
      requireWrite: () => undefined,
    },
    agents: { get: (id) => b.agents.find((agent) => agent.id === id) },
    zone: () => 'UTC',
    stopped: () => flags.stopped,
    notify: { removed: (_tx, link) => void removed.push(link) },
    ...overrides,
  };
  let sync = createTaskSync(deps);
  sync.follow(b.events);
  b.events.start();
  sync.start();
  const { conn } = t.db;

  const fixture = {
    ...b,
    deps,
    tracker,
    accounts,
    removed,
    flags,
    get sync() {
      return sync;
    },
    get sources() {
      return sync.services.taskSources;
    },
    get external() {
      return sync.services.tasks;
    },
    account(more: Partial<(typeof accounts)[number]> = {}): `acc_${string}` {
      const id = t.ids.next('acc');
      t.db.write((tx) =>
        tx.conn
          .prepare(
            `insert into integration_accounts (id, integration_id, external_id, name, handle,
               auth_method, connected_at) values (?, ?, ?, 'Work', 'work', 'token', 0)`,
          )
          .run(id, more.integrationId ?? 'linear', id),
      );
      accounts.push({
        id,
        integrationId: 'linear',
        status: 'connected',
        api: true,
        canWrite: true,
        ...more,
      });
      return id;
    },
    /** A link, and with `twoWay` one that writes. */
    async link(
      accountId: string,
      more: Partial<Parameters<typeof sync.services.taskSources.create>[0]> & {
        twoWay?: boolean;
        agentText?: boolean;
        agentComments?: boolean;
      } = {},
    ) {
      const { twoWay, agentText, agentComments, ...input } = more;
      const { value } = await sync.services.taskSources.create(
        {
          source: 'linear',
          accountId: accountId as `acc_${string}`,
          scopeId: TEAM,
          importMode: 'manual',
          ...input,
        },
        USER,
      );
      if (twoWay)
        await sync.services.taskSources.setTwoWay(
          {
            id: value.id,
            enabled: true,
            acknowledge: true,
            ...(agentText === undefined ? {} : { pushAgentText: agentText }),
            ...(agentComments === undefined ? {} : { pushAgentComments: agentComments }),
          },
          USER,
        );
      await fixture.quiet();
      return value.id;
    },
    async import(accountId: string, ref: string) {
      const { value } = await sync.services.tasks.importExternal(
        { source: 'linear', accountId: accountId as `acc_${string}`, ref },
        USER,
      );
      return value.id;
    },
    /** What the intake says when an issue changed. */
    async changed(accountId: string, id: string, via: 'poll' | 'webhook' = 'poll') {
      const { scopeId, updatedAt, createdAt } = tracker.require(id);
      b.emit('integration.event_received', {
        source: 'linear',
        accountId: accountId as `acc_${string}`,
        name: 'issue.changed',
        dedupKey: `issue:${id}:changed:${updatedAt.toString()}:${via}`,
        resource: `linear-team:${scopeId}`,
        via,
        payloadBlobId: `blb_${'a'.repeat(64)}`,
        fields: { issue: id, created: new Date(createdAt).toISOString() },
      });
      await fixture.quiet();
    },
    /** Waits for everything that was started. */
    async quiet() {
      for (let round = 0; round < 3; round += 1) {
        await settle();
        await sync.idle();
      }
    },
    async after(ms: number) {
      t.clock.advance(ms);
      await fixture.quiet();
    },
    /** The Core dies here: what it was doing never comes back to it. */
    async crash(first?: () => void) {
      const old = sync;
      const stopping = old.stop();
      first?.();
      await stopping;
      sync = createTaskSync(deps);
      sync.start();
      await fixture.quiet();
    },
    /** A run of an agent on a task. */
    runOn(agentId: string, taskId: string | null, more: Partial<RunFacts> = {}) {
      return b.run({ agentId, mode: 'full-access', worksOnTaskId: taskId, ...more });
    },
    rows: (taskId: string) =>
      conn
        .prepare('select * from task_sync_outbox where task_id = ? order by created_at, id')
        .all(taskId) as Record<string, unknown>[],
    states: (taskId: string) => fixture.rows(taskId).map(({ field, state }) => [field, state]),
    holds: (taskId: string) =>
      conn
        .prepare('select field, reason from task_field_holds where task_id = ? order by field')
        .all(taskId) as { field: string; reason: string }[],
    job: (linkId: string) =>
      conn.prepare('select * from sync_jobs where id = ?').get(`task-sync:${linkId}`) as
        Record<string, unknown> | undefined,
    codes: (taskId: string) => b.history(taskId).map(({ code }) => code),
    priority: (id: string, priority: TaskPriority, at?: number) =>
      tracker.edit(id, { priority, ...(at === undefined ? {} : { times: { priority: at } }) }, at),
  };
  return fixture;
}
export type SyncFixture = ReturnType<typeof syncFixture>;
