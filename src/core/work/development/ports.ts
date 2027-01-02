import type { ChangeFeed, Db, EventPublisher } from '../../db';
import type { Clock, IdGenerator } from '../../kernel';
import type { TaskBoard } from '../board';
import type { IssueView, PullRequestView } from '@koda/contracts/entities/forge';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';

/** What development links need from the forge cache and from projects (L17 §5.5, L20). */

/** A pull request as the forge last answered it. */
export type PullFacts = Pick<
  PullRequestView,
  | 'number'
  | 'title'
  | 'body'
  | 'state'
  | 'sourceBranch'
  | 'headSha'
  | 'fork'
  | 'added'
  | 'removed'
  | 'commits'
  | 'reviewDecision'
  | 'reviewers'
  | 'checks'
  | 'createdAt'
  | 'updatedAt'
> & {
  repoId: string;
  author: string;
  /** Opened from Koda, with the worktree it came from. */
  byKoda: boolean;
  worktreeId: string | null;
};

/** An issue as the forge last answered it, with the time of its last change upstream. */
export type IssueFacts = Pick<
  IssueView,
  | 'number'
  | 'title'
  | 'body'
  | 'state'
  | 'labels'
  | 'comments'
  | 'commentCount'
  | 'source'
  | 'author'
> & { repoId: string; url: string | null; updatedAt: number };

export interface ForgeFacts {
  pull(repoId: string, number: number): PullFacts | undefined;
  /** Pull requests whose newest commit is this one. */
  pullsAt(repoId: string, headSha: string): number[];
  /** Every pull request the cache holds, for a rebuild. */
  pulls(): Iterable<PullFacts>;
  issue(repoId: string, number: number): IssueFacts | undefined;
  /** Whether the login is the user's own account at the forge of this project. */
  isOwn(repoId: string, login: string): boolean;
  /** Reads one issue from the vendor now. */
  readIssue(repoId: string, number: number, signal: AbortSignal): Promise<IssueView>;
  accountId(repoId: string): string | null;
}

export interface Project {
  id: string;
  /** `owner/name`. */
  name: string;
  /** False for a folder without Git, where nobody can make a branch. */
  git: boolean;
  defaultBranch: string;
}

export interface LinkedTree {
  id: string;
  repoId: string;
  branch: string;
  taskId: string | null;
}

export interface Projects {
  get(repoId: string): Project | undefined;
  trusted(): string[];
  tree(worktreeId: string): LinkedTree | undefined;
  /** Worktrees that were made for a task. */
  taskTrees(): LinkedTree[];
  createBranch(repoId: string, name: string, base: string): Promise<void>;
}

export interface DevelopmentDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  board: Pick<TaskBoard, 'reads' | 'writes'>;
  forge: ForgeFacts;
  projects: Projects;
  agents: { name(agentId: string): string | undefined; works(agentId: string): boolean };
  /** `git.branchPrefix`. */
  branchPrefix(): string;
  warn(message: string, fields: Record<string, unknown>): void;
}

export type Caller = ConnectionCaller;
