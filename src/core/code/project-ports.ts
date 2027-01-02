import type {
  GitOid,
  GitProfileView,
  TrustPreview,
  WorktreeView,
} from '@koda/contracts/entities/code';
import type { CodeService } from '@koda/contracts/rpc/connection-service';
import type { forgeContract } from '@koda/contracts/rpc/forge';
import type { terminalContract } from '@koda/contracts/rpc/terminals';

export type ProjectService = Omit<
  CodeService,
  keyof typeof forgeContract | keyof typeof terminalContract
>;
export type ObjectFormat = 'sha1' | 'sha256';
export interface WorkingCopy {
  repoId: string;
  worktreeId: string;
  root: string;
  mainRoot: string;
  /** False in a project that is a folder without a repository (ADR 0212). No Git runs there. */
  git: boolean;
  format: ObjectFormat;
  hostId: string | null;
}

type RemoteTarget = { remote?: string | undefined; branch?: string | undefined };
export type GitToolAction =
  | { kind: 'status' }
  | { kind: 'diff'; staged: boolean; path?: string | undefined }
  | { kind: 'log'; limit: number; path?: string | undefined }
  | { kind: 'show'; rev: string }
  | { kind: 'branch'; name: string; from?: string | undefined }
  | { kind: 'switch'; name: string }
  | { kind: 'stash'; action: 'push' | 'pop' | 'apply' }
  | {
      kind: 'commit';
      message: string;
      paths?: string[] | undefined;
      all?: boolean | undefined;
      runHooks: boolean;
    }
  | { kind: 'fetch'; remote?: string | undefined }
  | ({ kind: 'pull' } & RemoteTarget)
  | ({ kind: 'push'; force: boolean; setUpstream?: boolean | undefined } & RemoteTarget);

export interface GitToolOwner {
  sessionId: string;
  agentId: string;
  runId?: string | undefined;
}
export interface GitToolContext extends Required<GitToolOwner> {
  runId: string;
  stepId: string;
  root: string;
  hostId: string | null;
  allowHost(input: { host: string; port: number }): boolean;
}
export interface GitToolPlan {
  push?: { head: string; branch: string; repoId: string; worktreeId: string };
  accountId?: string;
  target: string;
  binding: string;
  paths: readonly string[];
  runsCode: boolean;
  publish: boolean;
  endpoint?: GitEndpoint;
  perform(signal: AbortSignal, check: () => void, retry: boolean): Promise<string>;
}
export interface ForgeCheckout {
  repoId: string;
  worktreeId: string;
}
export interface ForgeOperands {
  head?: string | undefined;
  base?: string | undefined;
  ref?: string | undefined;
  path?: string | undefined;
}
export interface ForgeCheckoutPlan extends ForgeCheckout {
  binding: string;
  branch: string;
  headSha: string | null;
  check(): void;
}
export interface ProjectGitTools {
  forge?(owner: GitToolOwner): ForgeCheckout;
  prepareForge?(
    ctx: Omit<GitToolContext, 'allowHost'>,
    signal: AbortSignal,
    operands: ForgeOperands,
  ): Promise<ForgeCheckoutPlan>;
  available(owner: GitToolOwner): boolean;
  prepare(action: GitToolAction, ctx: GitToolContext, signal: AbortSignal): Promise<GitToolPlan>;
}

export interface GitEndpoint {
  host: string;
  port: number;
  protocol: 'ssh' | 'https';
  digest: string;
  separatePushUrl?: true;
}

export type GitInvocation = {
  /** Only the agent executor attaches its reviewed destination and current policy check. */
  agent?: {
    runId: string;
    stepId: string;
    execute: boolean;
    target?: GitEndpoint;
    pushHead?: string;
    check(): void;
    dispatched?(): void;
  };
  cwd: string;
  signal: AbortSignal;
  /** Core-built arguments starting at the subcommand. No shell, environment or user options. */
  argv: readonly [string, ...string[]];
  stdin?: Uint8Array;
  timeoutMs?: number;
  maxBytes?: number;
  /** Private panel diff only. Consume borrowed bytes synchronously and publish nothing before exit. */
  onDiffChunk?(chunk: Uint8Array): void;
  acceptExit?: readonly number[];
  /** Private temporary index owned by the checkpoint operation. */
  indexFile?: string;
  identity?: GitProfileView;
  transfer?: {
    repoId?: string;
    accountId?: string;
    remote: string;
    direction: 'fetch' | 'push' | 'clone';
  };
  /** The approved digest, obtained from the signed folder decision. Never an RPC field. */
  trustedHash?: string;
  /** Only an explicitly approved execute-class commit may invoke repository hooks. */
  runHooks?: boolean;
};

export interface ProjectGit {
  endpoint?(
    input: Pick<GitInvocation, 'cwd' | 'signal'> & {
      trustedHash: string;
      transfer: NonNullable<GitInvocation['transfer']>;
    },
  ): Promise<GitEndpoint>;
  run(input: GitInvocation): Promise<{ stdout: Buffer; exitCode: number }>;
  inspect(
    cwd: string,
    signal: AbortSignal,
  ): Promise<
    Pick<TrustPreview, 'gitConfigHash' | 'entries'> & {
      remoteHosts?: string[];
      observations?: [string, string][];
      programs?: { commitHooks: boolean; mergeDriver: boolean };
    }
  >;
  validate(value: string, kind: 'branch' | 'ref' | 'remote' | 'path' | 'url'): void;
  oid(value: string, format: ObjectFormat): GitOid;
}

export interface GitCheckpoint {
  ref: string;
  treeSha: GitOid;
  /** Untracked paths left out. The size is null for what is not one file, such as a repository. */
  skipped: { path: string; size: number | null }[];
}
export interface GitCheckpoints {
  createCheckpoint(
    worktreeId: string,
    input: {
      sessionId: string;
      label: 'run-start' | 'run-end';
      deadlineMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<GitCheckpoint>;
  changedPaths(worktreeId: string, fromTreeSha: GitOid, toTreeSha: GitOid): Promise<string[]>;
  restoreCheckpoint(
    worktreeId: string,
    ref: string,
    input: {
      paths: readonly string[];
      endTreeSha: GitOid;
      force: boolean;
      expectedConflictDigest?: string;
    },
  ): Promise<string[]>;
}
export interface SessionCheckout extends WorkingCopy {
  remoteHosts: readonly string[];
  valid(): boolean;
}

export interface ProjectAccess extends GitCheckpoints {
  authorizeSession(worktreeId: string, signal: AbortSignal): Promise<SessionCheckout>;
  resolve(worktreeId: string): WorkingCopy;
  sessionTarget(worktreeId: string): WorkingCopy;
  /** Allows only the bounded setup and archive lifecycle in addition to ready trees. */
  scriptTarget(worktreeId: string): WorkingCopy;
  primary(repoId: string): WorkingCopy;
  createBranch(repoId: string, name: string, startRef: string): Promise<void>;
  forkCheckpoint(worktreeId: string, ref: string, signal: AbortSignal): Promise<WorktreeView>;
  /** Exclusive across the worktree, independent of the alternate-index lock. */
  withWriter<T>(worktreeId: string, write: () => Promise<T>): Promise<T>;
}
