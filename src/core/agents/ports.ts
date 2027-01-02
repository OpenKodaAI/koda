import type * as z from 'zod';
import type {
  AgentSummary,
  AgentToolGrantSchema,
  FormSkillSchema,
  FormKnowledgeItemSchema,
  MascotSpec,
  ModelStatusSchema,
} from '@koda/contracts/entities/agent';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Locale } from '@koda/contracts/entities/settings';
import type { Principal } from '@koda/contracts/principal';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type {
  ActivityInputSchema,
  CreateInputSchema,
  CreateTeamInputSchema,
  ListInputSchema,
  SaveDraftInputSchema,
  SaveTemplateInputSchema,
  UpdateInputSchema,
  ValidateInputSchema,
} from '@koda/contracts/rpc/agents';
import type { CompanionWrite } from '../guardrails';
import type { WriteTx } from '../db';
import type { MemoryModule } from '../memory';
import type { AgentAccounting } from '../storage';

/**
 * Ports of the agents module (L10). Offered: the RPC facade (`AgentsService`), `AgentDirectory`
 * and the agent `SearchSource` (L25 §2.1). Needed: the ports of other modules, each with a no-op
 * M1 default in `defaults.ts` until its owner lands.
 */

export type MaybePromise<T> = T | Promise<T>;
type Out = KodaOutputs['agents'];
type OnboardingOut = KodaOutputs['onboarding'];

/** Who is calling: the principal (from the channel) and the client id (window or device). */
export interface CallContext {
  principal: Principal;
  clientId: string;
  /** An agent that makes another one gives it no wider mode than its own (L19 §3.5). */
  modeCap?: PermissionMode;
}

// ---------------------------------------------------------------------------------------------
// Offered

/** The `agents.*` and L10 `onboarding.*` procedures (L10 §3), with parsed input. */
export interface AgentsService {
  list(input: z.output<typeof ListInputSchema>, principal: Principal): MaybePromise<Out['list']>;
  get(input: { id: string }): MaybePromise<Out['get']>;
  activity(input: z.output<typeof ActivityInputSchema>): MaybePromise<Out['activity']>;
  instructionVersions(input: { id: string }): MaybePromise<Out['instructionVersions']>;
  templates(): MaybePromise<Out['templates']>;
  validate(input: z.output<typeof ValidateInputSchema>): MaybePromise<Out['validate']>;
  draft(ctx: CallContext): MaybePromise<Out['draft']>;
  saveDraft(
    input: z.output<typeof SaveDraftInputSchema>,
    ctx: CallContext,
  ): MaybePromise<Out['saveDraft']>;
  discardDraft(input: { id: string }, ctx: CallContext): MaybePromise<Out['discardDraft']>;
  create(input: z.output<typeof CreateInputSchema>, ctx: CallContext): Promise<Out['create']>;
  update(input: z.output<typeof UpdateInputSchema>, ctx: CallContext): Promise<Out['update']>;
  restoreInstructions(
    input: { id: string; version: number },
    ctx: CallContext,
  ): MaybePromise<Out['restoreInstructions']>;
  duplicate(
    input: { id: string; name?: string | undefined },
    ctx: CallContext,
  ): Promise<Out['duplicate']>;
  pause(input: { id: string }, ctx: CallContext): MaybePromise<Out['pause']>;
  resume(input: { id: string }, ctx: CallContext): MaybePromise<Out['resume']>;
  archive(
    input: { id: string; cancelRuns?: boolean | undefined },
    ctx: CallContext,
  ): Promise<Out['archive']>;
  unarchive(input: { id: string }, ctx: CallContext): MaybePromise<Out['unarchive']>;
  delete(input: { id: string; confirmName: string }, ctx: CallContext): Promise<Out['delete']>;
  reorder(input: { ids: string[] }, ctx: CallContext): MaybePromise<Out['reorder']>;
  saveTemplate(
    input: z.output<typeof SaveTemplateInputSchema>,
    ctx: CallContext,
  ): MaybePromise<Out['saveTemplate']>;
  renameTemplate(
    input: { id: string; name: string },
    ctx: CallContext,
  ): MaybePromise<Out['renameTemplate']>;
  deleteTemplate(input: { id: string }, ctx: CallContext): MaybePromise<Out['deleteTemplate']>;
  restoreTemplate(input: { id: string }, ctx: CallContext): MaybePromise<Out['restoreTemplate']>;
  starterTeam(): MaybePromise<OnboardingOut['starterTeam']>;
  createTeam(
    input: z.output<typeof CreateTeamInputSchema>,
    ctx: CallContext,
  ): Promise<OnboardingOut['createTeam']>;
}

/** An agent as other modules see it (no `deleting` rows). */
export interface AgentRef {
  id: string;
  name: string;
  role: string;
  mascot: MascotSpec;
  state: 'active' | 'paused' | 'archived';
  providerId: string | null;
  modelId: string | null;
  /** The agent's own permission mode (§2 `perm_mode`); conversations inherit it (L06). */
  permissionMode: PermissionMode;
}

/** A deleted agent's name and mascot (§2 `agent_tombstones`). */
export interface AgentTombstoneRef {
  id: string;
  name: string;
  mascot: MascotSpec;
  deletedAt: number;
}

/** Read port for other modules (conversations, settings, search): get, list, lead, active ids. */
export interface AgentDirectory {
  get(id: string): AgentRef | null;
  /** Non-archived agents (active and paused) in team order. */
  list(): AgentRef[];
  /** The workspace lead (§5.11) when it names a non-archived agent, else null. */
  lead(): string | null;
  /** Ids of non-archived agents, in team order. */
  activeIds(): string[];
  tombstone(id: string): AgentTombstoneRef | null;
  /** The first non-archived agent created, or null with none (L26 first-run landing). */
  firstCreated(): string | null;
  /** Output folders of every agent but the deleting ones (L26 §5.8 folder rules). */
  outputFolders(): string[];
}

/** L25 §2.1 search document of an agent (§3.5). */
export interface SearchDocument {
  title: string;
  body: string;
  keywords: string;
  hidden: boolean;
  /** ms since epoch. */
  updatedAt: number;
}

/** `SearchSource.document('agent', id)`: null once the agent is deleted (or deleting). */
export interface AgentSearchSource {
  document(kind: 'agent', entityId: string): SearchDocument | null;
  /** Every agent that has a document (any state but deleting), for `search.rebuild`. */
  entityIds(): string[];
}

// ---------------------------------------------------------------------------------------------
// Needed

/** L06 conversations (P6). */
export interface AgentConversations {
  /**
   * Opens the agent's DM, creating it when it has none (idempotent). `null` only from the M1
   * default, before the conversations module is wired.
   */
  openDm(agentId: string, principal: Principal): MaybePromise<{ conversationId: string } | null>;
  /** Delete cascade step 6 (§5.4): deletes the DMs whose only member is the agent. */
  deleteDms(agentId: string): MaybePromise<void>;
  /** Runs in the transaction that writes the new name. */
  renamed(tx: WriteTx, agent: { id: string; from: string; to: string }): void;
}

/** L06 runs (M3). M1: no runs. */
export interface RunControl {
  activeRuns(agentId: string): number;
  cancelRuns(agentId: string, tx?: WriteTx): void;
}

/** L09 prepares its own signature and writes inside the duplicate's transaction. */
export interface AgentBudgets {
  copyAgentDay(
    fromAgentId: string,
    companion?: CompanionWrite,
  ): Promise<(toAgentId: string, tx: WriteTx) => string | null>;
}

/**
 * The live facts the agent views show (L10 §5.6; adv-m3 renderer #1): the same values `agents.live`
 * streams, read once. `contextUsage` is the 0–1 share, null when there is no snapshot.
 */
export interface AgentLiveFactsPort {
  forAgent(agent: { id: string; paused: boolean }): AgentViewFacts;
  /** The same for a page of agents, with one statement per kind of row (R5686). */
  forAgents?(
    agents: readonly { id: string; paused: boolean }[],
  ): ReadonlyMap<string, AgentViewFacts>;
}

export interface AgentViewFacts {
  mood: AgentSummary['mood'];
  workingCount: number;
  contextUsage: number | null;
}

export type ModelStatus = z.infer<typeof ModelStatusSchema>;

/** A model choice of an agent (§2 `provider_id`, `model_id`, `credential_id`). */
export interface ModelChoice {
  providerId: string | null;
  modelId: string | null;
  /** The pinned credential; null = the connection's default. */
  credentialId: string | null;
}

/**
 * L04 model catalogue (model-policy, M2). The M1 default reports `unknown`, checks nothing, has
 * no default model and cannot classify a crossing.
 */
export interface ModelCatalog {
  /** Status of a chosen model (the Core reports `missing` itself when none is chosen). */
  status(providerId: string, modelId: string): ModelStatus;
  /** Absent = availability cannot be checked yet (the §5.1 check is skipped). */
  isModelAvailable?: (modelId: string, providerId: string | null) => boolean;
  /** `ModelDefaults.chat` (L04), or null when no provider is connected. */
  defaultChat(): { providerId: string; modelId: string } | null;
  /**
   * True when going from `from` to `to` is a crossing hop (L04 §5.9; `accessFor` of
   * `agents.update`, §3.2). Absent = it cannot be classified: every real change counts as crossing.
   */
  crosses?: (from: ModelChoice, to: ModelChoice) => boolean;
}

/** An agent's model references, offered to L04 model-policy (`modelUsage`, reachability). */
export interface AgentModelRef {
  id: string;
  name: string;
  providerId: string | null;
  modelId: string | null;
  credentialId: string | null;
  fallbackModelId: string | null;
  fallbackAllowCrossing: boolean;
}

/**
 * The agents' model, connection and credential references (no `deleting` rows), offered to L04:
 * model-policy reads `get`/`referencing` (`modelUsage`, reachability), providers the rest (L04
 * §5.2 pins, connection removal). One implementation over the agents table (`model-refs.ts`).
 */
export interface AgentModelRefs {
  get(agentId: string): AgentModelRef | undefined;
  /** Agents whose primary or fallback model is `modelId`, archived included, in team order. */
  referencing(modelId: string): AgentModelRef[];
  /** Agents pinning `credentialId` (`agents.credential_id`), in team order. */
  pinsOfCredential(credentialId: string): { id: string; name: string }[];
  /** Agents whose model, fallback or pinned credential is on the connection, in team order. */
  usersOfConnection(
    connectionId: string,
    credentialIds: readonly string[],
  ): { id: string; name: string }[];
  /** Clears `credential_id` of the agents pinning one of `credentialIds`, in `tx`; their ids. */
  unpinCredentials(tx: WriteTx, credentialIds: readonly string[], principal: Principal): string[];
}

/** L03 folder trust (P2). */
export interface FolderTrust {
  /** True when the real path is a trusted folder or inside one (L03 §5.13). */
  isTrusted(realPath: string): MaybePromise<boolean>;
  /** The project config files the question about the folder names (L03 §5.13). */
  configFiles(realPath: string): MaybePromise<readonly string[]>;
}

export type FormSkill = z.infer<typeof FormSkillSchema>;

export interface PreparedKnowledge {
  bind(tx: WriteTx, agentId: string): void;
  dispose(): Promise<void>;
}
export interface AgentKnowledge {
  prepare(
    items: readonly z.infer<typeof FormKnowledgeItemSchema>[],
    caller: CallContext,
  ): Promise<PreparedKnowledge>;
  copyItems(tx: WriteTx, from: string, to: string): void;
  deleteForAgent(tx: WriteTx, agentId: string): void;
  importFile(tx: WriteTx, agentId: string, blobId: string, name: string): string;
  importLink(tx: WriteTx, agentId: string, url: string): string;
}

/** Transactional participants and recoverable file cleanup (L10 §§5.2–5.4). */
/** L18: the routines of an agent, in the transaction that writes the agent. */
export interface AgentRoutines {
  /** Turns the definitions that an import kept into paused routines. */
  adopt(tx: WriteTx): void;
  /** Copies them, off, for the duplicate of an agent. */
  copy(tx: WriteTx, fromAgentId: string, toAgentId: string, principal: Principal): void;
}

export interface AgentContent {
  routines?: AgentRoutines;
  knowledge?: AgentKnowledge;
  memory?: Pick<MemoryModule, 'importNotes' | 'deleteForAgent'>;
  accounting?: Pick<AgentAccounting, 'summary' | 'invalidate' | 'onLimitChanged'> &
    Partial<Pick<AgentAccounting, 'summaries'>>;
  artifacts?: {
    outputChanged?(agentId: string): void;
    trashAgent(agentId: string): Promise<void>;
    releaseAgent(tx: WriteTx, agentId: string): void;
  };
  removeAgentServers?(agentId: string, actor: Principal): Promise<void>;
  cleanupFolders?(agentId: string): Promise<void>;
}

/** L12 skills and ownership of immutable template files. */
export interface SkillsPort {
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
  librarySkills(): readonly { id: string; name: string }[];
  disabledSkills(agentId: string): string[];
  setDisabled(tx: WriteTx, agentId: string, names: readonly string[]): void;
  count(agentId: string): number;
  /** Both of a page of agents in one read each (R5686); an agent without any is absent. */
  factsOf?(agentIds: readonly string[]): ReadonlyMap<string, { disabled: string[]; count: number }>;
  /** Enabled non-built-in library skill names, for a template (§5.8). */
  enabledLibrarySkills(agentId: string): string[];
  deleteForAgent(agentId: string): MaybePromise<void>;
}

export type ToolGrant = z.infer<typeof AgentToolGrantSchema>;

/** Reservation for one transaction. Agent updates also announce the permission row. */
export interface AgentGrantBatch extends CompanionWrite {
  prepare(withAgent: boolean): Promise<unknown>;
}

export interface IntegrationGrants {
  plan(
    agentId: string,
    tools: readonly ToolGrant[],
    actor: Principal,
    copyFrom?: string,
  ): AgentGrantBatch;
  list(agentId: string): ToolGrant[];
  /** The grants of a page of agents (R5686); an agent without any is absent. */
  listOf?(agentIds: readonly string[]): ReadonlyMap<string, ToolGrant[]>;
  /** Absent = no catalogue yet (the `toolUnknown` catalogue check is skipped). */
  isKnownIntegration?: (integrationId: string) => boolean;
}

/** The L26 settings this module reads, and the lead it writes in its own transactions (§5.11). */
export interface AgentSettings {
  permissionMode(): PermissionMode;
  /** L26 `agentLocale` (its default is the pinned first-run locale, so it may be async). */
  agentLocale(): MaybePromise<Locale>;
  /** `workspaceFolder` when set, else null (= `~/Koda`). */
  workspaceFolder(): string | null;
  /** Raw `workspace.leadAgentId` value. */
  leadAgentId(): string | null;
  setLeadAgentId(tx: WriteTx, agentId: string | null, principal: Principal): void;
}

/** File system outside the data dir (output folders, §5.2, §5.5). */
export interface AgentFs {
  homeDir(): Promise<string>;
  /** True on file systems that ignore case (macOS, Windows): paths compare case-folded. */
  readonly caseInsensitive: boolean;
  /** `realpath` of the nearest existing ancestor, joined with the rest of the path. */
  resolve(absolutePath: string): string;
  exists(path: string): boolean;
  /** True when `path` is a directory with no entries; false when missing or not empty. */
  isEmptyDir(path: string): boolean;
  /** Probe: the nearest existing ancestor is writable (create and delete a file) or readable. */
  accessible(path: string, access: 'read' | 'write'): boolean;
  /** `mkdir -p`, mode 0700 on POSIX. */
  mkdirp(path: string): void;
}

/**
 * M (L03 §5.14) through compose: the covered columns of `agents` signed into `perm_mac`. Absent in
 * unit tests and before the vault exists: rows stay `unsigned` and their modes are not trusted
 * above `ask` (L09 §5.19).
 */
export interface AgentCoveredWrites {
  storage(agentId: string): {
    outputDir: string;
    restrictToOutputDir: boolean;
    extraDirs: { path: string; access: 'read' | 'write' }[];
  };
  defaultDir(agentId: string): string;
  /** Holds the new row at what an unsigned row may hold until `signNew` (R5840). */
  inserted(tx: WriteTx, agentId: string): void;
  /** Gives the row the values it was inserted with and signs them. */
  signNew(tx: WriteTx, agentId: string, ticket: unknown): void;
  assertVerified(agentId: string): void;
  /** The `COVERED_ROWS` columns of `agents`. */
  readonly columns: readonly string[];
  unlocked(): boolean;
  /** A vault exists and is locked (no vault at all: rows are written unsigned, as before M3). */
  locked(): boolean;
  /** Step 1 for the agents about to change; `null` when nothing can be signed now. */
  prepare(agentIds: readonly string[]): Promise<unknown>;
  /** Inside the write: signs the stored row of `agentId` (`perm_mac`). */
  sign(tx: WriteTx, agentId: string, ticket: unknown): void;
  /** A narrowing while locked: overlay rows for the covered columns (§5.14 item 1). */
  narrow(
    tx: WriteTx,
    agentId: string,
    values: Readonly<Record<string, unknown>>,
    by: Principal,
  ): void;
  /** Retires the agent and covered FK children in the owner's final delete transaction. */
  remove<T>(agentId: string, by: Principal, commit: (tx: WriteTx) => T): Promise<T>;
}
