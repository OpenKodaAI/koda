import { seedAutomations } from './automations/seed';
import { MockInstalls } from './automations/host-install';
import { MockAutomations } from './automations/state';
import type { MockBridge } from './handlers/bridge';
import { MockRuntimes } from './runtimes/state';
import { MockCode } from './code/state';
import { MockHosts } from './hosts/state';
import { MockRemote } from './remote/state';
import { Connections } from './connections/state';
import type {
  Agent,
  AgentDraft,
  AgentTemplate,
  InstructionVersion,
} from '@koda/contracts/entities/agent';
import type { MediaHost } from '@koda/contracts/rpc/media';
import type { Conversation } from '@koda/contracts/entities/conversation';
import type { AuditRow, SecretMeta, TrustedFolder } from '@koda/contracts/entities/vault';
import type { Backup, ImportReport, JobSnapshot } from '@koda/contracts/entities/storage';
import type { MockVaultStart } from './params';
import type { User } from '@koda/contracts/entities/profile';
import type { MemoryEntry, MemoryRevision } from '@koda/contracts/entities/memory';
import { emptyEmbeddings } from './context/embeddings';
import { MockKnowledge } from './context/library';
import { MockSkills } from './context/skill-library';
import type { CompactRow } from './context/usage';
import { seedConversationFiles } from './context/conversation-files';
import { seedSignIns } from './computer/sign-ins';
import { MockComputer } from './computer/state';
import { MockVoice } from './context/voice';
import type { ArtifactRow } from './context/artifact-library';
import { MockTransfers } from './context/agent-package';
import { MockFiles } from './context/files';
import { fail, type MockKernel } from './kernel';
import { modelStatusOf } from './providers-ops';
import { MockScripts } from './simulator/scripted-model';
import { MockTools } from './tool-calls';
import { MockPolicy } from './policy';
import { seedPolicy } from './policy-seed';
import { MockProviders } from './providers-state';
import type { MockSeed } from './seed';
import { MOCK_SETTING_DEFAULTS } from './settings-defaults';
import { MockInbox } from './inbox/store';
import { MockUpdates } from './updates/state';
import { MockWork } from './work/rows';
import { seedWork } from './work/seed';
import { seedSources } from './work/sources';

/** A template row; `deletedAt` (ms) is set by a soft delete. */
export type MockTemplate = AgentTemplate & { deletedAt: number | null };

/** Everything one mock Core stores, in memory (lost on reload, like the legacy mock). */
export class MockState {
  readonly runtimes: MockRuntimes;
  /** Sidebar order is the array order (`agents.reorder`). */
  agents: Agent[];
  readonly conversations = new Map<string, Conversation>();
  readonly worktrees = new Map<string, `wtr_${string}`>();
  readonly tools: MockTools;
  readonly connections: Connections;
  readonly code: MockCode;
  readonly hosts: MockHosts;
  readonly remote: MockRemote;
  readonly updates: MockUpdates;
  /** `?safe=1` (L01 §5.3). */
  safeMode = false;
  readonly automations: MockAutomations;
  readonly installs: MockInstalls;
  readonly bridges = new Map<string, MockBridge>();
  /** Window id → the client that named it (`notifications.setPresence`). */
  readonly windows = new Map<string, string>();
  /** Tasks and their workflow (L17). */
  readonly work: MockWork;
  readonly files: MockFiles;
  readonly transfers = new MockTransfers();
  readonly measurements = new Map<string, string>();
  readonly artifacts = new Map<string, ArtifactRow>();
  readonly voice = new MockVoice();
  readonly computer: MockComputer;
  readonly compactions = new Map<string, CompactRow>();
  readonly skills: MockSkills;
  readonly knowledge = new MockKnowledge();
  readonly embeddings = emptyEmbeddings();
  readonly memories = new Map<string, MemoryEntry>();
  readonly memoryWrites = new Map<string, { day: string; count: number }>();
  readonly memoryProposals = new Map<string, (next?: MemoryEntry) => void>();
  readonly memoryHistory = new Map<string, MemoryRevision[]>();
  readonly scripts = __KODA_TEST_HOOKS__ ? new MockScripts() : null;
  /** States that a test leaves out, to see that the behaviour cases miss them (R5526). */
  skips: ReadonlySet<string> | null = null;
  crashed = false;
  readonly policy = new MockPolicy();
  readonly storageJobs = new Map<string, JobSnapshot>();
  readonly exports = new Map<string, string>();
  readonly backups: Backup[] = [];
  /** What the person did with inbox items, and the items of the demo (L25). */
  readonly inbox: MockInbox;
  profile: User;
  readonly settings = new Map<string, unknown>();
  onboarding: { completedAt: string | null; skipped: boolean };
  legacyImportedAt: string | null = null;
  /** L03 vault state (`?vault=` picks another start, L03 §4.1); a set-up vault is unlocked. */
  vault: { state: MockVaultStart | 'unlocked'; method: string | null } = {
    state: 'unlocked',
    method: 'safe-storage',
  };
  readonly secrets = new Map<string, SecretMeta>();
  readonly trustedFolders = new Map<string, TrustedFolder>();
  readonly mediaHosts = new Map<string, MediaHost>([
    [
      'avatars.githubusercontent.com',
      { host: 'avatars.githubusercontent.com', source: 'default', pathPrefix: '/u/' },
    ],
    [
      'gitlab.com',
      { host: 'gitlab.com', source: 'default', pathPrefix: '/uploads/-/system/user/avatar/' },
    ],
    [
      'secure.gravatar.com',
      { host: 'secure.gravatar.com', source: 'default', pathPrefix: '/avatar/' },
    ],
  ]);
  readonly auditLog: AuditRow[] = [];
  keyCreatedAt: string | null = null;
  passphraseCheck: Promise<ArrayBuffer> | null = null;
  recoveryCheck: Promise<ArrayBuffer> | null = null;
  /** Wrong passphrases in a row, and until when the next one is refused (L03 §5.1). */
  readonly unlock = { failures: 0, nextAt: 0 };
  /** What an import or a restore turned off (`?imported=1`, or a finished `storage.import`). */
  importReport: ImportReport | null = null;
  readonly legacyReview = new Map<string, unknown>();
  /** `onboarding.createTeam` runs: idempotency key → starter id → agent id (L10 §5.10). */
  readonly onboardingRuns = new Map<string, Map<string, string>>();
  /** Saved templates, newest first; a deleted one keeps `deletedAt` for 24 h (L10 §5.8). */
  templates: MockTemplate[];
  /** The one creation draft of this (single) client (L10 §4.2). */
  draft: AgentDraft | null = null;
  /** Instruction versions per agent, newest first (L10 §2). */
  readonly versions = new Map<string, InstructionVersion[]>();
  /** Connections, credentials, models and defaults (L04, M2). */
  readonly providers: MockProviders;

  constructor(
    readonly kernel: MockKernel,
    seed: MockSeed,
  ) {
    this.code = new MockCode(kernel, seed.agents.length > 0);
    this.hosts = new MockHosts(kernel, seed.agents.length > 0);
    this.updates = new MockUpdates(kernel);
    this.remote = new MockRemote(this, seed.agents.length > 0);
    this.automations = new MockAutomations(kernel);
    this.installs = new MockInstalls(kernel, this.hosts, this.automations);
    if (seed.agents.length > 0) seedAutomations(this.automations);
    this.work = new MockWork(kernel);
    seedWork(this.work, seed.agents.length > 0);
    this.inbox = new MockInbox(seed.agents.length > 0);
    this.connections = new Connections(seed.agents.length > 0);
    seedSources(this);
    this.tools = new MockTools(kernel);
    this.files = new MockFiles(kernel);
    this.skills = new MockSkills(kernel);
    this.agents = seed.agents;
    seedPolicy(this);
    if (seed.agents.length > 0) seedSignIns(this);
    for (const tree of seed.worktrees) this.worktrees.set(tree, tree);
    this.templates = seed.templates.map((template) => ({ ...template, deletedAt: null }));
    for (const conversation of seed.conversations)
      this.conversations.set(conversation.id, conversation);
    this.profile = seed.profile;
    this.providers = new MockProviders(kernel, seed.providers);
    this.providers.localServers = seed.localServers;
    this.runtimes = new MockRuntimes(this.providers, this.settings);
    this.computer = new MockComputer(this, seed.agents.length > 0);
    // A seeded workspace has been through onboarding; an empty one is a first run.
    this.onboarding = {
      completedAt: seed.agents.length > 0 ? new Date(kernel.startedAt).toISOString() : null,
      skipped: false,
    };
    if (seed.agents.length > 0) seedConversationFiles(this);
  }

  audit(
    name: string,
    entityKind: string | null,
    entityId: string | null,
    payload: AuditRow['payload'] = {},
  ): void {
    this.auditLog.unshift({
      id: this.kernel.newId('evt'),
      seq: this.auditLog.length + 1,
      at: this.kernel.iso(),
      name,
      entityKind,
      entityId,
      payload,
      principal: 'local-desktop',
      origin: null,
    });
  }

  agent(id: string): Agent {
    const agent = this.agents.find((candidate) => candidate.id === id);
    if (!agent) fail('agent.not_found', id);
    return this.withModelStatus(agent);
  }

  /** Derives `modelStatus` from the providers tables on read, as the Core does (L10 §6). */
  withModelStatus(agent: Agent): Agent {
    agent.disabledSkills = this.skills.disabledNames(agent.id);
    agent.modelStatus = modelStatusOf(this.providers, agent.providerId, agent.modelId);
    return agent;
  }

  /** Writes a new revision of the agent and records `(agents, id)`; returns the changeSeq. */
  putAgent(next: Agent): number {
    const index = this.agents.findIndex((candidate) => candidate.id === next.id);
    if (index < 0 && next.disabledSkills.length)
      this.skills.setDisabled(next.id, next.disabledSkills);
    const stamped = { ...next, rev: next.rev + (index >= 0 ? 1 : 0), updatedAt: this.kernel.iso() };
    if (index >= 0) this.agents[index] = stamped;
    else this.agents.push(stamped);
    return this.kernel.change('agents', next.id);
  }

  /** Records a new instruction version when `text` differs from the current one (L10 §2). */
  writeVersion(agent: Agent, text: string, author: InstructionVersion['author']): number {
    const list = this.versionsOf(agent);
    const current = list.find((row) => row.version === agent.instructionsVersion);
    if (current && current.text === text) return agent.instructionsVersion;
    const version = (list[0]?.version ?? 0) + 1;
    const next = [{ version, author, createdAt: this.kernel.iso(), text }, ...list];
    // Newest 50 kept, plus version 1.
    this.versions.set(
      agent.id,
      next.filter((row, index) => index < 50 || row.version === 1),
    );
    return version;
  }

  /** The agent's versions, newest first; an agent written without one gets its current text. */
  versionsOf(agent: Agent): InstructionVersion[] {
    let list = this.versions.get(agent.id);
    if (!list) {
      list = [
        {
          version: agent.instructionsVersion,
          author: 'user',
          createdAt: agent.createdAt,
          text: agent.instructions,
        },
      ];
      this.versions.set(agent.id, list);
    }
    return list;
  }

  conversation(id: string): Conversation {
    const conversation = this.conversations.get(id);
    if (!conversation) fail('conversation.not_found', id);
    return conversation;
  }

  putConversation(next: Conversation, isNew = false): number {
    this.conversations.set(next.id, {
      ...next,
      rev: isNew ? next.rev : next.rev + 1,
      updatedAt: this.kernel.iso(),
    });
    return this.kernel.change('conversations', next.id);
  }

  setting(key: string): unknown {
    if (this.settings.has(key)) return this.settings.get(key);
    // The only default that follows another setting (`locale-time-format` of the registry).
    if (key === 'timeFormat') return this.setting('locale') === 'en' ? '12h' : '24h';
    return MOCK_SETTING_DEFAULTS[key]?.default;
  }
}
