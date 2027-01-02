import { useEffect, useMemo } from 'react';
import type { RepoView, RepoDetails, WorktreeView } from '@koda/contracts/entities/code';
import type { PullRequestView } from '@koda/contracts/entities/forge';
import type { Repo } from '@/domain';
import { resolveRepoProfile } from '@/domain/git-profiles';
import { usePagedQuery, useQuery, type PagedQueryResult, type QueryResult } from './data/hooks';
import { readQuery } from './data/read';
import { usePagedQueries } from './data/paged-queries';
import { coreEntityId, legacyEntityId } from './legacy/fixture-ids';

export type {
  RepoView,
  RepoDetails,
  WorktreeView,
  SourceControlView,
  DiffNoteView,
  TrustPreview,
  ForgeStatus,
} from '@koda/contracts/entities/code';
export type {
  PullRequestView,
  IssueView,
  ReviewCommentView,
  PipelineView,
} from '@koda/contracts/entities/forge';
import type { TerminalView as TerminalRecord } from '@koda/contracts/entities/terminals';
export type TerminalView = TerminalRecord & { generation?: number };
export type { TerminalEvent, TerminalSize } from '@koda/contracts/entities/terminals';

/**
 * A project can be a folder without a Git repository (L20 §5.1). It has one place to work in, and no
 * branch, no changes and no forge. Everything that asks Git looks at this first.
 */
export const hasGit = (repo: Pick<Repo, 'git'>) => repo.git !== false;
/** What a list calls a project: `owner/name`, or only the name of a folder without Git. */
export const projectName = (repo: Pick<Repo, 'git' | 'owner' | 'name'>) =>
  hasGit(repo) ? `${repo.owner}/${repo.name}` : repo.name;

/** URL aliases are a web presentation detail. Only contract ids cross the transport. */
export const projectInput = (repoId: string) => ({ repoId: coreEntityId('rep', repoId) });
export const treeInput = (worktreeId: string) => ({ worktreeId: coreEntityId('wtr', worktreeId) });
export const pullInput = (repoId: string, number: number) => ({ ...projectInput(repoId), number });

/** A failed refetch keeps the last good value (L30 §2.1). The caller shows the error beside it. */
export function lastValue<T>({ status, data }: Pick<QueryResult<T>, 'status' | 'data'>) {
  return status === 'ready' || status === 'error' ? data : undefined;
}
/** The paged form: rows are worth showing after a success or beside a later failure. */
export function hasRows({ status, items }: Pick<PagedQueryResult<unknown>, 'status' | 'items'>) {
  return status === 'ready' || (status === 'error' && items.length > 0);
}

function treeView(row: WorktreeView) {
  return { ...row, id: legacyEntityId(row.id), repoId: legacyEntityId(row.repoId) };
}

export type Checkout = Omit<WorktreeView, 'id' | 'repoId'> & { id: string; repoId: string };
export type Project<T extends RepoView = RepoView> = Omit<T, 'id' | 'worktrees'> & {
  id: string;
  worktrees: Checkout[];
};

function projectView<T extends RepoView>(row: T): Project<T> {
  return { ...row, id: legacyEntityId(row.id), worktrees: row.worktrees.map(treeView) };
}

export function useProject(repoId: string, preview = false) {
  const query = useQuery(
    'code.getRepo',
    { ...projectInput(repoId), ...(preview ? { preview: true } : {}) },
    { enabled: !!repoId },
  );
  const row = lastValue(query);
  const data = useMemo(() => (row ? projectView<RepoDetails>(row) : undefined), [row]);
  return { ...query, data };
}

/** Project registration is bounded at 200. Load both pages for the sidebar and commands. */
export function useProjects() {
  const query = usePagedQuery('code.listRepos', { limit: 100 });
  const { status, hasMore, refetching, error, fetchNext, items } = query;
  useEffect(() => {
    if (status === 'ready' && hasMore && !refetching && !error) void fetchNext();
  }, [status, hasMore, refetching, error, fetchNext, items]);
  const loaded = hasRows(query);
  const data = useMemo(() => (loaded ? items.map(projectView) : undefined), [loaded, items]);
  return { ...query, data };
}

export function useGitProfiles() {
  const query = useQuery('code.listGitProfiles', {});
  const data = query.status === 'ready' ? query.data : undefined;
  const usage: Record<string, number> = data?.usage ?? {};
  return { ...query, profiles: data?.profiles ?? [], usage };
}

export function useRepoGitProfile(repo: Pick<Repo, 'gitProfileId' | 'host'> | undefined) {
  const { profiles, status, refetch } = useGitProfiles();
  return {
    ...resolveRepoProfile(profiles, repo?.gitProfileId ?? null, repo?.host),
    empty: profiles.length === 0,
    status,
    refetch,
  };
}

/** Keep draft requests distinct, even when a host also includes them in the open feed. */
export function useOpenPulls(repoId: string) {
  const input = projectInput(repoId);
  const open = usePagedQuery('code.listPulls', { ...input, state: 'open' });
  const draft = usePagedQuery('code.listPulls', { ...input, state: 'draft' });
  const items = useMemo(
    () =>
      Array.from(new Map([...open.items, ...draft.items].map((row) => [row.number, row])).values()),
    [open.items, draft.items],
  );
  return { open, draft, items };
}

export type { JobLogChunk, ExplanationEvent } from '@koda/contracts/entities/forge';
export type { TerminalSnapshot } from '@koda/contracts/entities/terminals';

export function usePipelines(repoId: string) {
  return usePagedQuery('code.listPipelines', projectInput(repoId));
}
export function usePipeline(repoId: string, pipelineId: string) {
  return useQuery('code.getPipeline', { ...projectInput(repoId), pipelineId });
}
export function pipelineHref(repoId: string, id: string) {
  return `/code/${legacyEntityId(repoId)}/pipelines/${encodeURIComponent(id)}`;
}

const openLists = (projects: readonly { id: string }[]) =>
  projects.flatMap((repo) =>
    (['open', 'draft'] as const).map((state) => ({ ...projectInput(repo.id), state })),
  );

/**
 * What the home screen says about code: the first page of each project's open pull requests, and
 * the state of the checkout the user is on. The complete lists are in the project.
 */
export function useProjectActivity(
  projects: readonly Project[],
  current?: { repo: { id: string }; worktree: { id: string } },
) {
  const lists = usePagedQueries(
    'code.listPulls',
    useMemo(() => openLists(projects.filter(hasGit)), [projects]),
  );
  const ready =
    projects
      .find((repo) => repo.id === current?.repo.id)
      ?.worktrees.find((tree) => tree.id === current?.worktree.id)?.state === 'ready';
  const source = useQuery('code.sourceControl', treeInput(current?.worktree.id ?? ''), {
    enabled: ready,
  });
  const runs = useQuery('code.listPipelines', projectInput(current?.repo.id ?? ''), {
    enabled: current !== undefined,
  });
  const pulls = useMemo(() => {
    const rows = new Map<string, PullRequestView>();
    for (const row of lists.flatMap((list) => list.items))
      rows.set(row.repoId + '#' + row.number, row);
    return [...rows.values()].map((row) => ({ ...row, repoId: legacyEntityId(row.repoId) }));
  }, [lists]);
  const pipelines = useMemo(
    () => (runs.data?.items ?? []).map((row) => ({ ...row, repoId: legacyEntityId(row.repoId) })),
    [runs.data],
  );
  const waiting =
    lists.some((list) => list.status === 'loading') ||
    (ready && source.status === 'loading') ||
    (current !== undefined && runs.status === 'loading');
  const missing =
    lists.some((list) => list.hasMore || list.status === 'unavailable' || list.error) ||
    (current !== undefined &&
      (!ready || !runs.data || !!runs.data.nextCursor || !source.data || source.data.truncated));
  return {
    pulls,
    pipelines,
    sourceControl: ready ? source.data : undefined,
    partialActivity: !waiting && missing,
    waiting,
  };
}

/** Every project, for a loader outside React (at most 200, the Core's own bound). */
export async function loadProjects() {
  const projects: Project[] = [];
  let page = await readQuery('code.listRepos', { limit: 100 });
  for (;;) {
    projects.push(...page.items.map(projectView));
    if (!page.nextCursor || projects.length >= 200) return projects;
    page = await readQuery('code.listRepos', { limit: 100, cursor: page.nextCursor });
  }
}
