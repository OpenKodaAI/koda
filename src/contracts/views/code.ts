import type { ID, ISODate } from './common';
import type { DiffFile } from './chat';

export type GitHost = GitProvider;

export interface Host {
  id: ID;
  name: string;
  kind: 'local' | 'ssh' | 'cloud';
  address?: string;
  status: 'online' | 'offline' | 'connecting';
}

export interface Worktree {
  id: ID;
  repoId: ID;
  name: string;
  branch: string;
  baseBranch: string;
  primary?: boolean;
  added: number;
  removed: number;
  /** Conversations (coding sessions) running in this worktree. */
  sessionIds: ID[];
  status: 'working' | 'needs-you' | 'done' | 'failed' | 'idle';
  pullRequestNumber?: number;
  checks?: 'passing' | 'failing' | 'pending';
}

export interface Repo {
  id: ID;
  name: string;
  owner: string;
  host: GitHost;
  hostId: ID;
  defaultBranch: string;
  worktrees: Worktree[];
  /** The Git profile agents work under in this project. Absent means the default profile. */
  gitProfileId?: ID;
  reviewerAgentId?: ID;
  ciAgentId?: ID;
  trust?: 'trusted' | 'untrusted';
  /** False for a folder without a Git repository. */
  git?: boolean;
}

/** Where a Git profile's account lives. `local` is an identity with no hosted account. */
export type GitProvider = 'github' | 'gitlab' | 'bitbucket' | 'local';

/**
 * Who signs the work in a project: a hosted account plus the author identity and signing key
 * used for commits. Each project uses one profile; agents working there commit, push and open
 * pull requests as it.
 */
export interface GitProfile {
  id: ID;
  /** The user's name for it, e.g. "Acme — work" or "Personal". */
  label: string;
  provider: GitProvider;
  /** The connected integration account behind it (`Integration.id` / `IntegrationAccount.id`). */
  integrationId?: ID;
  accountId?: ID;
  /** Account handle on the provider, e.g. "@maya-acme". */
  handle?: string;
  authorName: string;
  authorEmail: string;
  signing: { kind: 'none' | 'ssh' | 'gpg'; key?: string };
  /** Used by projects that have not picked a profile. Exactly one profile is the default. */
  isDefault: boolean;
}

export interface FileChange {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';
  staged: boolean;
  added: number;
  removed: number;
}

export interface SourceControlState {
  worktreeId: ID;
  branch: string;
  baseBranch: string;
  ahead: number;
  behind: number;
  changes: FileChange[];
  diffs: DiffFile[];
  recentCommits: { sha: string; message: string; author: string; at: ISODate }[];
  /** Inline review notes already left on these changes (by agents or the user). */
  notes?: ReviewComment[];
}

export interface Check {
  id: ID;
  name: string;
  status: 'success' | 'failure' | 'running' | 'queued' | 'skipped' | 'cancelled';
  durationSeconds?: number;
  detail?: string;
  /** Tail of the check's log, shown when the check is expanded. */
  log?: string;
}

export interface ReviewComment {
  id: ID;
  author: { name: string; kind: 'human' | 'agent' | 'bot'; agentId?: ID };
  at: ISODate;
  body: string;
  /** Set for inline review comments. */
  path?: string;
  line?: number;
  resolved?: boolean;
  replies?: ReviewComment[];
  /** Set when the comment is the summary of a submitted review. */
  review?: 'approved' | 'changes-requested' | 'commented';
}

export interface PullRequest {
  repoId: ID;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  author: { name: string; kind: 'human' | 'agent'; agentId?: ID };
  sourceBranch: string;
  targetBranch: string;
  /** The source branch is in another repository. */
  fork?: boolean;
  added: number;
  removed: number;
  filesChanged: number;
  commits: number;
  labels: string[];
  reviewers: { name: string; state: 'approved' | 'changes-requested' | 'pending' | 'commented' }[];
  reviewDecision: 'approved' | 'changes-requested' | 'review-required';
  mergeable: 'clean' | 'conflicts' | 'blocked' | 'checking';
  checks: Check[];
  comments: ReviewComment[];
  files: DiffFile[];
  /** Tasks and issues this pull request closes or relates to. */
  linked?: { kind: 'task' | 'issue'; id: string; title: string }[];
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** A comment on an issue, as synced from its tracker. */
export interface IssueComment {
  id: ID;
  author: string;
  at: ISODate;
  body: string;
}

export interface Issue {
  repoId: ID;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  author: string;
  labels: { name: string; hue: number }[];
  assigneeAgentId?: ID;
  comments: IssueComment[];
  source: 'github' | 'gitlab' | 'linear' | 'jira';
  createdAt: ISODate;
}

export interface PipelineJob {
  id: ID;
  name: string;
  status: Check['status'];
  durationSeconds?: number;
  /** Tail of the job log, shown when a job is selected. */
  log?: string;
}

export interface Pipeline {
  id: ID;
  repoId: ID;
  /** Workflow name, e.g. "CI". */
  name: string;
  branch: string;
  commitSha: string;
  commitMessage: string;
  trigger: 'push' | 'pull-request' | 'schedule' | 'manual';
  status: Check['status'];
  startedAt: ISODate;
  durationSeconds?: number;
  stages: { name: string; jobs: PipelineJob[] }[];
  stagesInferred?: boolean;
  /** CI agent's plain-language explanation of a failure ("Explain failure"). */
  failureSummary?: string;
}

export interface TerminalSession {
  id: ID;
  title: string;
  cwd: string;
  lines: { kind: 'prompt' | 'output' | 'error' | 'success'; text: string }[];
  running: boolean;
}
