import type {
  Skill,
  SkillPlacement,
  SkillDetail,
  ReviewSkill,
} from '@koda/contracts/entities/skills';
import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import type { skillInputs } from './write-request';
import type { Principal } from '@koda/contracts/principal';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { FormSkill, SkillsPort } from '../agents';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../db';
import type { ApprovalsService } from '../guardrails';
import type { Clock, IdGenerator, Logger } from '../kernel';
import type * as Storage from '../storage';
import type { Blobs, PathGrants, StorageBridge, ArchiveFile } from '../storage';
import type { UploadClaims } from '../uploads';

export interface SkillAudience {
  external?: boolean;
}
export interface SkillSession extends SkillAudience {
  gitCommonDir?: string;
  root: string;
  runtime: 'claude-cli' | 'codex' | 'copilot' | 'acp';
  hostId?: string;
}
export interface SkillCli {
  ownership: {
    issue(skillId: string, digest: string): string;
    accepts(skillId: string, digest: string, proof: string): boolean;
  };
  /** Resolve the signed working scope again at each start and turn boundary. */
  session(agentId: string, sessionId: string): SkillSession | undefined;
  canUseRoot(root: string): boolean;
  canGenerate(path: string): boolean;
  reviewed(path: string, digest: string): boolean;
  /** Signed common Git directory for a linked worktree. Never trust its .git text. */
  gitCommonDir?(root: string): string | undefined;
  taint(tx: WriteTx, sessionId: string, skillId: string, agentId: string): void;
  warn(sessionId: string, key: 'skills.materialize_failed', agentId: string): void;
}
export interface SkillLease {
  synced(): boolean;
  /** The verified files still have the same metadata. Reads no session, policy or database state. */
  untouched(): boolean;
  root: string;
  beforeTurn(): Promise<void>;
  release(): Promise<void>;
}

export interface WriteProvenance {
  agentId: string;
  rootRunId: string;
  runId: string;
  callId: string;
  external: boolean;
  exposed: boolean;
  tainted: boolean;
  sources: readonly string[];
  mode: string;
  depth: number;
}
export interface SkillWrite extends WriteProvenance {
  askReasons?: ReasonCode[] | undefined;
  op: 'create_skill' | 'revise_skill';
  input: unknown;
}
export interface SkillResult {
  skill_id: string | null;
  version?: number;
  status: 'created' | 'pending_approval' | 'deferred';
  callId?: string;
}
export interface SkillsHost {
  connected(): boolean;
  send(request: SkillWrite): Promise<SkillResult>;
  defer(request: SkillWrite): Promise<void>;
  refused(request: SkillWrite, code: string): void;
}

export type SkillArchives = Pick<
  typeof Storage,
  | 'validateArchiveEntries'
  | 'readValidatedFolder'
  | 'readValidatedZip'
  | 'writeZip'
  | 'SKILL_ARCHIVE_LIMITS'
  | 'createKeyedMutex'
>;
export interface SkillsDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  dataDir: string;
  /** Effective local zone, matching budgets and the device timezone setting. */
  timezone(): string;
  resourcesDirs: readonly string[];
  blobs: Blobs;
  claims: UploadClaims;
  archives: SkillArchives;
  approvals: Pick<ApprovalsService, 'raise'> & {
    supersedeProposal(tx: WriteTx, id: string): boolean;
  };
  redact(text: string): string;
  reviseDisabledSkills(tx: WriteTx, ids: readonly string[]): void;
  required(
    agentId: string | undefined,
    integrationId: string,
  ): { granted: boolean; connected: boolean };
  /** Guard the whole source, including any quarantined ancestor and its existing aliases. */
  verifySource(path: string): void;
  paths?: PathGrants;
  bridge?: StorageBridge;
  cli?: SkillCli;
  host?: SkillsHost;
}

export interface SkillAgents extends SkillsPort {
  createMany(
    tx: WriteTx,
    agentId: string,
    skills: readonly FormSkill[],
    options?: { principal: Principal; templateId?: string | null },
  ): void;
  copy(tx: WriteTx, fromAgentId: string, toAgentId: string, principal?: Principal): void;
  captureTemplate(
    tx: WriteTx,
    templateId: string,
    sourceAgentId: string,
    principal: Principal,
  ): void;
  releaseTemplate(tx: WriteTx, templateId: string): void;
}

export interface SkillDiscovery {
  skills: Skill[];
  deferred: Skill[];
  search: boolean;
}

export interface SkillImport {
  review: ReviewSkill;
  commit(tx: WriteTx, placement: SkillPlacement, trust: boolean, rename?: string): Skill;
  release(): void;
}

/** A skill as it goes to another computer: with the digests of its files (L24b §5.15). */
export interface CarriedSkill {
  skill: Skill;
  files: {
    path: string;
    sizeBytes: number;
    script: boolean;
    executable: boolean;
    blobId: string;
  }[];
}

export interface SkillsModule {
  inputs: typeof skillInputs;
  service: ContextService<'skills'>;
  agents: SkillAgents;
  commands(
    agentId: string,
    audience?: SkillAudience,
  ): Pick<Skill, 'id' | 'name' | 'description' | 'version'>[];
  index(agentId: string, audience?: SkillAudience): Skill[];
  /** What `index` lists, for a run that a host carries out. */
  carried(agentId: string, audience?: SkillAudience): CarriedSkill[];
  discover(
    agentId: string,
    windowTokens: number,
    count: (text: string) => number,
    audience?: SkillAudience,
  ): SkillDiscovery;
  search(
    agentId: string,
    query: string,
    limit?: number,
    audience?: SkillAudience,
  ): Pick<Skill, 'name' | 'title' | 'description' | 'available'>[];
  loadInvoked(agentId: string, name: string, stepId: string, audience: SkillAudience): SkillDetail;
  load(agentId: string, name: string, version?: number, audience?: SkillAudience): SkillDetail;
  readFile(
    agentId: string,
    name: string,
    path: string,
    audience?: SkillAudience,
  ): Promise<Uint8Array>;
  readText(agentId: string, name: string, path: string, audience?: SkillAudience): Promise<string>;
  write(request: SkillWrite): Promise<SkillResult>;
  replay(
    request: SkillWrite,
    known: Pick<WriteProvenance, 'tainted' | 'exposed' | 'external' | 'sources'>,
  ): Promise<SkillResult>;
  resolveApproval(tx: WriteTx, id: string): void;
  canMaterialize(agentId: string, session: SkillSession): boolean;
  materialize(agentId: string, sessionId: string): Promise<SkillLease>;
  recoverCheckouts(): Promise<void>;
  prepareImport(folder: string, files: readonly ArchiveFile[]): Promise<SkillImport>;
  exportFiles(id: string): Promise<ArchiveFile[]>;
  boot(): Promise<void>;
  /** Somebody else wrote the rows: a host gets its skills from the desktop (L24b §5.15). */
  refresh(): void;
  maintain(): Promise<void>;
  settle(): Promise<void>;
  close(): Promise<void>;
}
