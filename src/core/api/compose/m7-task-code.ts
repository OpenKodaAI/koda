import * as z from 'zod';
import { IssueSchema, PullRequestSchema } from '@koda/contracts/entities/forge';
import type { ForgeTarget, IssueSource } from '../../forge';
import type {
  ForgeFacts,
  IssueFacts,
  LinkedTree,
  Project,
  Projects,
  PullFacts,
} from '../../work/development';
import type { Kernel } from './types';

/** Projects and the forge cache as development links read them (L17 §5.5, L20 §2). */

const StoredIssue = IssueSchema.extend({ at: z.iso.datetime({ offset: true }) });

interface PullRow {
  repoId: string;
  payload: string;
  byKoda: number;
  worktreeId: string | null;
}

/** The newest answer about an object, whichever of the user's accounts asked for it. */
const NEWEST = `and key glob '*:' || ? order by fetched_at desc limit 1`;
const PULL = `select f.repo_id as repoId, f.payload_json as payload, k.number is not null as byKoda,
    k.worktree_id as worktreeId
  from forge_objects f left join koda_pulls k
    on k.repo_id = f.repo_id and k.number = cast(substr(f.key, instr(f.key, ':') + 1) as integer)
  where f.kind = 'pull'`;

function toPull(row: PullRow | undefined): PullFacts[] {
  if (!row) return [];
  const pull = PullRequestSchema.safeParse(JSON.parse(row.payload));
  if (!pull.success) return [];
  const { author, ...data } = pull.data;
  return [{ ...data, author: author.name, byKoda: row.byKoda === 1, worktreeId: row.worktreeId }];
}

export interface TaskCode {
  resolve(repoId: string): ForgeTarget | null;
  issues: IssueSource;
}

export function forgeFacts(k: Kernel, code: () => TaskCode): ForgeFacts {
  const { conn } = k.db;
  const pull = conn.prepare(`${PULL} and f.repo_id = ? ${NEWEST}`);
  const pulls = conn.prepare(`${PULL} order by f.fetched_at`);
  const at = conn
    .prepare(
      `select distinct cast(substr(key, instr(key, ':') + 1) as integer) from forge_objects
        where repo_id = ? and kind = 'pull' and head_sha = ?`,
    )
    .pluck();
  const issue = conn
    .prepare(
      `select payload_json from forge_objects where kind = 'issue' and repo_id = ? ${NEWEST}`,
    )
    .pluck();
  const account = conn.prepare('select 1 from integration_accounts where id = ?');
  return {
    pull: (repoId, number) => toPull(pull.get(repoId, number.toString()) as PullRow | undefined)[0],
    pullsAt: (repoId, headSha) => at.all(repoId, headSha) as number[],
    pulls: () => (pulls.all() as PullRow[]).flatMap(toPull),
    issue(repoId, number): IssueFacts | undefined {
      const payload = issue.get(repoId, number.toString());
      if (typeof payload !== 'string') return undefined;
      const stored = StoredIssue.safeParse(JSON.parse(payload));
      if (!stored.success) return undefined;
      const { at: updated, url = null, ...data } = stored.data;
      return { ...data, url, updatedAt: Date.parse(updated) };
    },
    isOwn(repoId, login) {
      const plain = (name: string) => name.replace(/^@/, '').toLowerCase();
      const target = code().resolve(repoId);
      return target !== null && plain(target.handle) === plain(login);
    },
    readIssue: (repoId, number, signal) => code().issues.read(repoId, number, signal),
    accountId(repoId) {
      // A sign-in of the vendor's own tool has no row, and a task can only name a row.
      const id = code().resolve(repoId)?.accountId;
      return id !== undefined && account.get(id) !== undefined ? id : null;
    },
  };
}

export function taskProjects(
  k: Kernel,
  code: () => {
    projects: {
      trustedProjects(): { id: string }[];
      access: { createBranch(repoId: string, name: string, base: string): Promise<void> };
    };
  },
): Projects {
  const { conn } = k.db;
  const repo = conn.prepare(
    `select id, case owner when '' then name else owner || '/' || name end as name,
        default_branch as defaultBranch, git from repos where id = ?`,
  );
  const TREE = 'select id, repo_id as repoId, branch, task_id as taskId from worktrees';
  const tree = conn.prepare(`${TREE} where id = ?`);
  const trees = conn.prepare(`${TREE} where task_id is not null order by created_at desc, id desc`);
  return {
    get(id) {
      const row = repo.get(id) as (Omit<Project, 'git'> & { git: number }) | undefined;
      return row && { ...row, git: row.git === 1 };
    },
    trusted: () =>
      code()
        .projects.trustedProjects()
        .map(({ id }) => id),
    tree: (id) => tree.get(id) as LinkedTree | undefined,
    taskTrees: () => trees.all() as LinkedTree[],
    createBranch: (repoId, name, base) => code().projects.access.createBranch(repoId, name, base),
  };
}
