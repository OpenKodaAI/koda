import type { ForgeStatus } from '@koda/contracts/entities/code';
import type { IssueView } from '@koda/contracts/entities/forge';
import type { CodeService } from '@koda/contracts/rpc/connection-service';
import type { forgeContract } from '@koda/contracts/rpc/forge';
import type { Principal } from '@koda/contracts/principal';

export type ForgeService = Pick<CodeService, keyof typeof forgeContract>;

export interface PullSource {
  branch: string;
  headSha: string;
  source: 'same-repo' | 'fork';
  /** Bitbucket may require fetching the source repository instead of a pull ref. */
  cloneUrl?: string;
}

export interface ProjectForge {
  status(repoId: string): ForgeStatus;
  cacheScope(repoId: string, worktreeId?: string): string | undefined;
  pullSource(repoId: string, number: number, signal: AbortSignal): Promise<PullSource>;
  issueTitle(repoId: string, number: number, signal: AbortSignal): Promise<string>;
  refresh(repoId: string): void;
}
/** One issue as the vendor has it now, for its import as a task (L17 §5.10.2). Its text is not trusted. */
export interface IssueSource {
  read(repoId: string, number: number, signal: AbortSignal): Promise<IssueView>;
}
export interface IssueAssignment {
  repoId: string;
  number: number;
  agentId: string;
  title: string;
  url: string;
  /** Who assigned it: the run it starts answers to this person (L09 §5.6.3). */
  principal: Principal;
}
export interface IssueImport {
  assign(
    input: IssueAssignment,
    signal: AbortSignal,
  ): Promise<{ taskId: string; worktreeId: string }>;
}

import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { Db, EventPublisher, ChangeFeed } from '../db';
import type { Clock, IdGenerator } from '../kernel';
import type { OAuthTransport } from '../provider-net';

export interface ForgeTarget {
  repoId: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
  host: string;
  path: string;
  accountId: string;
  handle: string;
  userId?: string;
  format: 'sha1' | 'sha256';
  expired?: boolean;
  /** Only a new sign-in helps. An account that expired by the clock or is out of reach may recover. */
  lost?: boolean;
}
export interface ForgeRun {
  repoId: string;
  number?: number;
  worktreeId?: string;
  agentId: string;
  purpose: 'comments' | 'fix' | 'review' | 'explain-failure';
  untrusted: string;
  readOnly: boolean;
  ephemeral: boolean;
  caller: ConnectionCaller;
}
export interface ForgeDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  transport: OAuthTransport;
  /** Signed project, selected account and canonical remote. Never inferred from vendor data. */
  resolve(repoId: string, worktreeId?: string): ForgeTarget | null;
  authorize(
    target: ForgeTarget,
    signal: AbortSignal,
  ): Promise<{
    origin: string;
    headers: Record<string, string>;
    clean<T>(v: T): T;
    signal: AbortSignal;
    verifyExpiry?(): Promise<boolean>;
  }>;
  pushed(worktreeId: string, signal: AbortSignal): Promise<{ branch: string; headSha: string }>;
  activeAgent(worktreeId: string): string | undefined;
  draftPrs(): boolean;
  /** The secret of a webhook, read at the moment of the call. */
  hookSecret?(ref: string): string;
  /** The run that worked in a worktree when a pull request came out of it. */
  pullRun?(worktreeId: string, agentId: string, at: number): string | undefined;
  run(
    input: ForgeRun,
    signal: AbortSignal,
  ): Promise<{ sessionId: string; runId: string; answer?: string }>;
  issues?: IssueImport;
  linked?(repoId: string, number: number): { kind: 'issue' | 'task'; id: string; title: string }[];
  assignee?(repoId: string, number: number): string | undefined;
}
