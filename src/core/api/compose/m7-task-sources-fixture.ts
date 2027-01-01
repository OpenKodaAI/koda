import type { Id } from '@koda/contracts/ids';
import { desktopFixture, type Desktop } from './m4-fixture';
import { channelDesktop, type ChannelDesktop } from './m7-channels-fixture';
import { linearDesktop } from './m7-linear-fixture';
import { taskBoard, type TaskDesktop } from './m7-task-fixture';

/** A desktop with a board and an account of Linear, whose API holds the issues of one team. */

interface User {
  id: string;
  name: string;
}
export interface Issue {
  id: string;
  identifier: string;
  url: string;
  title: string;
  description: string;
  priority: number;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  trashed: boolean;
  state: User & { type: string };
  assignee: User | null;
  creator: User;
  team: { id: string; key: string; name: string; organization: { id: string } };
  labels: { nodes: User[] };
  history: { nodes: object[] };
  comments: { nodes: object[] };
}

const ANNA = { id: 'u1', name: 'Anna' };
const STATES = [
  { id: 's1', name: 'Backlog', type: 'backlog', position: 1 },
  { id: 's2', name: 'Todo', type: 'unstarted', position: 2 },
  { id: 's3', name: 'In Progress', type: 'started', position: 3 },
  { id: 's4', name: 'In Review', type: 'started', position: 4 },
  { id: 's5', name: 'Done', type: 'completed', position: 5 },
];
const LABELS = [
  { id: 'l1', name: 'Bug' },
  { id: 'l2', name: 'Design' },
];
const TEAM = { id: 'T1', key: 'ENG', name: 'Engineering', organization: { id: 'org' } };

export function linearApi(token: string, now: () => number) {
  const issues = new Map<string, Issue>();
  const state = {
    /** The operations it was asked for, and the changes that it took. */
    asked: [] as string[],
    changes: [] as Record<string, unknown>[],
    /** Runs before a change is applied. Throws for a connection that breaks. */
    before: null as (() => void) | null,
    /** Runs after a change was applied and before its answer. */
    after: null as (() => void) | null,
  };
  const iso = () => new Date(now()).toISOString();
  const find = (id: unknown) =>
    issues.get(String(id)) ?? [...issues.values()].find((issue) => issue.identifier === id);

  function change(issue: Issue, input: Record<string, unknown>, actor: User = ANNA): void {
    const before = issue.state;
    if (typeof input['title'] === 'string') issue.title = input['title'];
    if (typeof input['description'] === 'string') issue.description = input['description'];
    if (typeof input['priority'] === 'number') issue.priority = input['priority'];
    const next = STATES.find(({ id }) => id === input['stateId']);
    if (next) issue.state = next;
    issue.updatedAt = iso();
    issue.history.nodes.unshift({
      id: `h${String(issue.history.nodes.length + 1)}-${issue.id}`,
      createdAt: iso(),
      actor,
      fromState: next ? before : null,
      toState: next ?? null,
      fromTitle: input['title'] === undefined ? null : 'before',
      toTitle: input['title'] ?? null,
      updatedDescription: input['description'] !== undefined,
      fromPriority: input['priority'] === undefined ? null : -1,
      toPriority: input['priority'] ?? null,
    });
  }

  const page = <T extends { updatedAt?: string }>(all: T[], filter: unknown) => {
    const since = (filter as { updatedAt?: { gte?: string } } | undefined)?.updatedAt?.gte ?? '';
    return {
      nodes: all.filter(({ updatedAt }) => (updatedAt ?? '') >= since),
      pageInfo: { hasNextPage: false, endCursor: null },
    };
  };

  function answer(operation: string, variables: Record<string, unknown>): object {
    const all = [...issues.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    switch (operation) {
      case 'KodaViewer':
      case 'KodaSelf':
        return { viewer: { id: 'koda-user', name: 'Koda' }, organization: { id: 'org' } };
      case 'KodaChanges':
        return { issues: page(all, variables['issues']), comments: page([], undefined) };
      case 'KodaTeams':
        return { teams: { nodes: [TEAM], pageInfo: { hasNextPage: false, endCursor: null } } };
      case 'KodaTeam':
        return {
          team:
            variables['id'] === TEAM.id
              ? { ...TEAM, states: { nodes: STATES }, members: { nodes: [ANNA] } }
              : null,
        };
      case 'KodaSearch':
      case 'KodaLatest':
        return { found: { nodes: all } };
      case 'KodaLabels':
        return {
          issueLabels: { nodes: LABELS, pageInfo: { hasNextPage: false, endCursor: null } },
        };
      case 'KodaUpdate': {
        state.before?.();
        const issue = find(variables['id']);
        const input = variables['input'] as Record<string, unknown>;
        state.changes.push(input);
        if (issue) change(issue, input, { id: 'koda-user', name: 'Koda' });
        state.after?.();
        return { done: { success: issue !== undefined } };
      }
      case 'KodaComment': {
        const { id, issueId, body } = variables['input'] as Record<string, string>;
        state.changes.push({ comment: body });
        find(issueId)?.comments.nodes.unshift({ id, body, createdAt: iso(), user: ANNA });
        return { done: { success: true } };
      }
      case 'KodaFindComment':
        return { comment: null };
      default:
        return { issue: find(variables['id']) ?? null };
    }
  }

  return {
    state,
    issues,
    change,
    add(number: number, patch: Partial<Issue> = {}): Issue {
      const issue: Issue = {
        id: `i${String(number)}`,
        identifier: `ENG-${String(number)}`,
        url: `https://linear.app/x/issue/ENG-${String(number)}`,
        title: `Tide table ${String(number)}`,
        description: 'Check the *north* gauge.',
        priority: 2,
        dueDate: null,
        createdAt: iso(),
        updatedAt: iso(),
        archivedAt: null,
        trashed: false,
        state: STATES[1] as Issue['state'],
        assignee: null,
        creator: ANNA,
        team: TEAM,
        labels: { nodes: [{ id: 'l1', name: 'Bug' }] },
        history: { nodes: [] },
        comments: { nodes: [] },
        ...patch,
      };
      issues.set(issue.id, issue);
      return issue;
    },
    async serve(request: Request): Promise<Response> {
      if (request.headers.get('authorization') !== `Bearer ${token}`)
        return new Response(null, { status: 401 });
      const { query, variables } = (await request.json()) as {
        query: string;
        variables: Record<string, unknown>;
      };
      const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? '';
      state.asked.push(operation);
      const headers = { date: new Date(now()).toUTCString() };
      return Response.json({ data: answer(operation, variables) }, { headers });
    },
  };
}

type Provider = Parameters<typeof desktopFixture>[0];

export const sourcesDesktop = (start: Provider) =>
  sourcesOn(() => channelDesktop(desktopFixture(start)));

export const sourcesOn =
  (team: () => Promise<ChannelDesktop>) =>
  async ({ credential = true } = {}) => {
    let board: TaskDesktop | undefined;
    const x = await linearDesktop(
      async (): Promise<Desktop> => {
        board = await taskBoard(team);
        return board.t;
      },
      { credential: false },
    );
    if (!board) throw new Error('no board');
    const api = linearApi(x.linear.state.apiToken, () => x.t.clock.now());
    x.linear.vendors['api.linear.app'] = api.serve;
    if (credential) await x.addCredential();
    const { client } = x.t;
    const accountId = x.accountId as Id<'acc'>;
    const outbox = () =>
      x.t.db
        .prepare<[], { field: string; state: string; hold_reason: string | null; id: string }>(
          'select id, field, state, hold_reason from task_sync_outbox order by rowid',
        )
        .all();
    return {
      ...x,
      d: board,
      api,
      accountId,
      outbox,
      async link(input: Partial<Parameters<typeof client.taskSources.create>[0]> = {}) {
        const { value } = await client.taskSources.create({
          source: 'linear',
          accountId,
          scopeId: 'T1',
          importMode: 'auto',
          ...input,
        });
        await x.pass(10_000, 1_000);
        return value;
      },
      /** Waits until this many tasks exist: a poll writes files, which takes real time. */
      async tasks(count: number) {
        const all = () =>
          x.t.db
            .prepare<[], { id: string; external_key: string }>(
              'select id, external_key from tasks order by external_key',
            )
            .all();
        await x.until(() => all().length >= count);
        const [first, ...rest] = all();
        if (!first) throw new Error('no task');
        return [first, ...rest] as const;
      },
      twoWay: async (id: Id<'tsl'>) => {
        await client.taskSources.setTwoWay({ id, enabled: true, acknowledge: true });
        await x.pass(10_000, 1_000);
      },
      async imported(number: number, patch: Partial<Issue> = {}) {
        api.add(number, patch);
        const { value } = await client.tasks.importExternal({
          source: 'linear',
          accountId,
          ref: `ENG-${String(number)}`,
        });
        return value;
      },
      needsYou: async () =>
        (await x.t.client.needsYou.list({})).items.filter(({ key }) => key.startsWith('push:')),
      decisions: () =>
        x.t.db
          .prepare<[], { title_key: string; count: number; read_at: number | null }>(
            "select * from inbox_items where title_key = 'inbox.task_push_pending' order by rowid",
          )
          .all(),
    };
  };
