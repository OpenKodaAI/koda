import { afterEach } from 'vitest';
import type { TaskStatus, WorkflowTrigger } from '@koda/contracts/entities/workflow';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import {
  createEventCursors,
  createEventStore,
  createWorkEvents,
  type ChangeFeed,
  type Db,
} from '../../db';
import { createForge, type ForgeTarget } from '../../forge';
import {
  createDomainBus,
  type EventBus,
  type FakeClock,
  type IdGenerator,
  type KernelEvents,
} from '../../kernel';
import { createTaskBoard } from '../../work/board';
import { createDevelopment } from '../../work/development';
import { late } from './late';
import { forgeFacts, taskProjects } from './m7-task-code';
import type { Kernel } from './types';

export const at = '2026-01-01T00:00:00Z';
const noThreads = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
const topic = {
  state: 'open',
  user: { login: 'alice' },
  head: { ref: 'topic', repo: { full_name: 'org/project' } },
  base: { ref: 'main', repo: { full_name: 'org/project' } },
  created_at: at,
  updated_at: at,
  additions: 4,
  deletions: 1,
  commits: 1,
  changed_files: 1,
};

interface TestDb {
  db: Db;
  clock: FakeClock;
  ids: IdGenerator;
  feed: ChangeFeed;
  bus: EventBus<KernelEvents>;
  close(): void;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean();
});

/** The forge module over a vendor that answers from memory; the user is `bob` there. */
function forge(
  t: TestDb,
  agentId: string,
  peer: (request: Request, path: string) => Response | Promise<Response>,
) {
  const repoId = t.ids.next('rep');
  t.db.conn
    .prepare(
      `insert into repos (id, path, name, owner, object_format, default_branch, created_at,
         updated_at) values (?, '/project', 'project', 'org', 'sha1', 'main', 0, 0)`,
    )
    .run(repoId);
  const target: ForgeTarget = {
    repoId,
    accountId: t.ids.next('acc'),
    provider: 'github',
    host: 'github.com',
    path: 'org/project',
    handle: 'bob',
    format: 'sha1',
  };
  const domainBus = createDomainBus();
  const resolve = (): ForgeTarget => ({ ...target });
  const { service, issues, close } = createForge({
    ...t,
    events: createEventStore(t),
    domainBus,
    resolve,
    activeAgent: () => undefined,
    authorize: (_target, signal) =>
      Promise.resolve({
        origin: 'https://api.github.com',
        headers: { Authorization: 'fixture' },
        signal,
        clean: (value) => value,
      }),
    transport: {
      send: async (request) => peer(request, new URL(request.url).pathname),
      checkOAuth: () => Promise.resolve(),
    },
    pushed: () => Promise.resolve({ branch: 'topic', headSha: '1'.repeat(40) }),
    draftPrs: () => false,
    run: () => Promise.reject(new Error('no run')),
  });
  cleanups.push(async () => {
    await close();
    t.close();
  });
  return { ...t, service, issues, resolve, domainBus, agentId, target, repoId };
}

/**
 * The board next to the real forge module: a vendor over a fake transport, its stored events, the
 * links and the rules. The runs of an agent are in `m7-task-runs.test.ts`.
 */

export const USER = { principal: 'local-desktop', clientId: 'test' } as const;
export const BRANCH = 'ada/koda-1-chart-the-reef';

type Json = Record<string, unknown>;
interface Vendor {
  pulls: Map<number, Json>;
  reviews: Json[];
  check: string | null;
  issues: Map<number, Json>;
  notes: Json[];
}

export function forgeDesk(t: TestDb, agentId: string) {
  const vendor: Vendor = {
    pulls: new Map(),
    reviews: [],
    check: null,
    issues: new Map(),
    notes: [],
  };
  let minute = 0;
  const now = () => `2026-01-01T00:${String((minute += 1)).padStart(2, '0')}:00Z`;
  const f = forge(t, agentId, (_request, path) => {
    const [, kind, number, rest] = /\/(pulls|issues)(?:\/(\d+))?(?:\/(\w+))?$/.exec(path) ?? [];
    if (path === '/graphql')
      return Response.json({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: noThreads,
              reviewDecision: vendor.reviews.at(-1)?.['state'] ?? 'REVIEW_REQUIRED',
            },
          },
        },
      });
    if (path.endsWith('/check-runs'))
      return Response.json({
        check_runs:
          vendor.check === null
            ? []
            : [
                vendor.check === 'running'
                  ? { id: 1, name: 'build', status: 'in_progress' }
                  : { id: 1, name: 'build', conclusion: vendor.check, completed_at: now() },
              ],
      });
    if (rest === 'reviews') return Response.json(vendor.reviews);
    if (rest === 'comments')
      return Response.json(
        kind === 'issues' && vendor.issues.has(Number(number)) ? vendor.notes : [],
      );
    if (kind && !rest) {
      const all = kind === 'pulls' ? vendor.pulls : vendor.issues;
      if (!number) return Response.json([...all.values()]);
      const one = all.get(Number(number));
      return one ? Response.json(one) : new Response(null, { status: 404 });
    }
    return Response.json([]);
  });
  f.db.conn
    .prepare(
      `insert into integration_accounts
         (id, integration_id, external_id, name, handle, auth_method, connected_at)
       values (?, 'github', '1', 'test', 'bob', 'token', 0)`,
    )
    .run(f.target.accountId);
  const k = {
    ...f,
    events: createEventStore(f),
    settings: { get: () => 'koda/' },
  } as unknown as Kernel;
  const development = late<ReturnType<typeof createDevelopment>>('development');
  const board = createTaskBoard({
    db: f.db,
    feed: f.feed,
    clock: f.clock,
    ids: f.ids,
    events: k.events,
    domainBus: f.domainBus,
    agents: {
      get: (id) => (id === f.agentId ? { id, name: 'Ada', archived: false } : undefined),
      all: () => [{ id: f.agentId, name: 'Nova', archived: false }],
      leadId: () => null,
    },
    runs: { facts: () => undefined, tasksCreated: () => 0 },
    repoExists: () => true,
    maxChainDepth: () => 2,
    links: {
      ofRun: () => [],
      ofBranch: (...input) => development.get().links.ofBranch(...input),
      ofPull: (...input) => development.get().links.ofPull(...input),
      otherPullOpen: (...input) => development.get().links.otherPullOpen(...input),
    },
    facets: {
      of: (ids) =>
        new Map(
          [...development.get().facets(ids)].map(([id, code]) => [id, { development: code }]),
        ),
    },
  });
  const started: string[] = [];
  const warnings: string[] = [];
  const dev = createDevelopment({
    db: f.db,
    feed: f.feed,
    clock: f.clock,
    ids: f.ids,
    events: k.events,
    domainBus: f.domainBus,
    board,
    forge: forgeFacts(k, () => ({ issues: f.issues, resolve: f.resolve })),
    projects: taskProjects(k, () => ({
      projects: {
        trustedProjects: () => [{ id: f.repoId }],
        access: { createBranch: () => Promise.resolve() },
      },
    })),
    agents: { name: (id) => (id === f.agentId ? 'Ada' : undefined), works: () => true },
    branchPrefix: () => 'koda/',
    warn: (message) => void warnings.push(message),
  });
  development.set(dev);
  board.attachRuns({
    changed(change) {
      if (change.assignment && change.by.actor.kind === 'user') started.push(change.task.id);
      return false;
    },
    commented: () => undefined,
    linkAccepted: dev.linkAccepted,
  });
  const failures: string[] = [];
  const events = createWorkEvents({
    db: f.db,
    clock: f.clock,
    cursors: createEventCursors(f),
    onFeedAppended: (handler) => f.bus.on('feed.appended', () => handler()),
    warn: (message, fields) => void failures.push(`${message} ${JSON.stringify(fields)}`),
  });
  dev.follow(events);
  board.follow(events);
  events.start();
  const tasks = board.services.tasks as Required<NonNullable<WorkServices['tasks']>>;
  const workflow = board.services.workflow as Required<NonNullable<WorkServices['workflow']>>;
  const sha = (n: number) => n.toString(16).padStart(40, '0');

  return {
    f,
    vendor,
    dev,
    board,
    tasks,
    workflow,
    events,
    started,
    warnings,
    failures,
    sha,
    /** Opens or changes a pull request at the vendor. */
    pull(number: number, change: Json = {}) {
      const before = vendor.pulls.get(number) ?? {
        ...topic,
        number,
        title: `Pull ${number.toString()}`,
        body: '',
        user: { login: 'bob' },
        head: { ...topic.head, sha: sha(number), ref: `topic-${number.toString()}` },
        created_at: now(),
      };
      vendor.pulls.set(number, { ...before, ...change, updated_at: now() });
    },
    issue(number: number, change: Json = {}) {
      const before = vendor.issues.get(number) ?? {
        number,
        title: 'Totals are wrong',
        body: 'See @Nova',
        state: 'open',
        user: { login: 'alice' },
        comments: 1,
        labels: [{ name: 'bug', color: 'ff0000' }],
        created_at: at,
      };
      vendor.issues.set(number, { ...before, ...change, updated_at: now() });
    },
    head: (number: number, ref: string, n = number, fork = false) => ({
      head: {
        sha: sha(n),
        ref,
        repo: { full_name: fork ? 'stranger/project' : 'org/project' },
      },
    }),
    poll: (resource: 'pulls' | 'issues' | 'checks') =>
      f.service.refreshForge({ repoId: f.repoId as `rep_${string}`, resource }, { ...USER }),
    task: async (title: string, stateId: TaskStatus = 'planned') =>
      (await tasks.create({ title, stateId }, USER)).value,
    get: (id: string) => tasks.get({ id: id as `tsk_${string}` }, USER),
    branch(name: string, worktreeId?: string) {
      f.db.write((tx) => {
        k.events.append(tx, {
          name: 'git.branch_created',
          principal: 'system',
          audit: false,
          payload: {
            repoId: f.repoId,
            branch: name,
            createdByKoda: true,
            dedupKey: `branch:${name}`,
            ...(worktreeId ? { worktreeId } : {}),
          },
        });
        f.feed.append(tx, [{ topic: 'status', entityId: null, op: 'invalidate' }]);
      });
    },
    moves: (id: string) =>
      f.db.conn
        .prepare(
          'select via, dedup_key as key from task_events where task_id = ? and via is not null order by rowid',
        )
        .all(id) as { via: WorkflowTrigger | 'external'; key: string }[],
    suggestions: () =>
      f.db.conn
        .prepare(
          'select id, task_id, ref, found_in, state from task_link_suggestions order by rowid',
        )
        .all() as { id: string; task_id: string; ref: string; found_in: string; state: string }[],
  };
}
