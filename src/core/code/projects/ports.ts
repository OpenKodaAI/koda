import type { DiffNoteView, GitProfileView, RepoView } from '@koda/contracts/entities/code';
import type { Principal } from '@koda/contracts/principal';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { Db, ChangeFeed, WriteTx, EventPublisher, SettingsRepository } from '../../db';
import type { ProjectForge } from '../../forge';
import type { Clock, IdGenerator } from '../../kernel';
import type { PathGrants } from '../../secrets';
import type { TerminalSessions } from '../../terminals';
import type { Workspace } from '../../workspace';
import type { ProjectGit } from '../ports';

/** A folder of its own for the index of one snapshot, on the computer of the project. */
export type PrivateFolder = <T>(
  task: (dir: string, copy: (from: string, to: string) => Promise<void>) => Promise<T>,
) => Promise<T>;

/** What differs for the projects of a host without a Core of its own (L20 §5.1, L24b §5.7). */
export interface ProjectPlace extends Pick<
  ProjectsDeps,
  'git' | 'workspace' | 'trust' | 'allowed' | 'worktreePath' | 'createParent'
> {
  hostId: string;
  privateFolder: PrivateFolder;
  /** Connects the host, and learns where its folders are when nobody looked yet. */
  ready(signal?: AbortSignal): Promise<void>;
  /** Waits a while for a link that was lost. `host.offline` when it stays away. */
  back(signal?: AbortSignal): Promise<void>;
  /** Whether it is connected now. Work that nobody asked for connects no host. */
  up(): boolean;
  /** `~` is the home folder there. */
  expand(path: string): string;
  /** Where a clone goes when nobody named a folder. */
  projectsPath: string;
}

export interface ProjectsDeps extends EventPublisher {
  /**
   * On a host with a Core: its desktop says which projects there are, and who commits in them
   * (R4907). A profile of another project is never the default of this one.
   */
  given?: boolean;
  /** On a host: the folder of a checkout with its head, after a look that it still is one. */
  gitDirOf?(main: string, root: string): Promise<string>;
  /** The computer of these projects. Absent on this one. */
  hostId?: string;
  /** The same work on another computer. */
  place?(hostId: string): ProjectPlace;
  privateFolder?: PrivateFolder;
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  feed: ChangeFeed;
  settings: Pick<SettingsRepository, 'get'>;
  /** A verified local observation only. Missing or expired observations require publish. */
  protectedBranch?(input: {
    repoId: string;
    worktreeId: string;
    remote: string;
    branch: string;
    signal: AbortSignal;
  }): Promise<boolean | undefined>;
  git: ProjectGit;
  workspace: Workspace;
  forge: ProjectForge;
  terminals: Pick<TerminalSessions, 'runScript'>;
  grants: Pick<PathGrants, 'redeem'>;
  trust: {
    /** The home folder, a system folder and the like: nobody can trust it (L03 §5.13). */
    forbidden(path: string): Promise<boolean>;
    preview(path: string): Promise<{ configFiles: string[]; configHash: string | null }>;
    current(path: string): string | undefined;
    sign<T>(
      path: string,
      digest: string,
      principal: Principal,
      write: (tx: WriteTx) => T,
      review: { configHash: string | null; prior: string | undefined },
    ): Promise<T>;
    revoke<T>(
      path: string,
      principal: Principal,
      write: (tx: WriteTx) => T,
      expectedDigest: string,
    ): Promise<T>;
  };
  allowed(realPath: string): boolean;
  redact(text: string): string;
  runTempRoot: string;
  worktreePath: string;
  createParent(path: string, recheck: () => void): Promise<void>;
  /** This computer and the hosts of the user (L24b). */
  hosts(): KodaOutputs['code']['listHosts'];
  userName(): string;
  account(
    id: string,
  ): Pick<GitProfileView, 'accountState' | 'handle' | 'integrationId' | 'provider'> | undefined;
  provider(host: string): RepoView['host'] | undefined;
  open(path: string, reveal: boolean): Promise<void>;
  sendNotes(scope: string, notes: DiffNoteView[], caller: ConnectionCaller): Promise<string>;
}
