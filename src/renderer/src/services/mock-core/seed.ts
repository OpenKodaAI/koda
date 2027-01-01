import type {
  Agent as LegacyAgent,
  AgentTemplate as LegacyTemplate,
  Conversation as LegacyConversation,
} from '@/domain';
import type { Agent, AgentTemplate } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import type { User } from '@koda/contracts/entities/profile';
import { agents as legacyAgents } from '../../mocks/agents';
import { savedTemplates } from '../../mocks/templates';
import { currentUser } from '../../mocks/user';
import { conversations as legacyConversations, repos as legacyRepos } from '../../mocks/workspace';
import { providers as legacyProviders } from '../../mocks/providers';
import { activityRows } from './agent-activity';
import { fixtureId } from './kernel';
import { buildProvidersSeed, localServersOf, seededModelId } from './providers-seed';
import type { MockLocalServer, MockProvidersSeed } from './providers-state';
import { MOCK_SETTINGS_ENV } from './settings-defaults';

/** What a mock Core starts with (`?seed=`). */
export type MockSeedName = 'default' | 'empty';

export interface MockSeed {
  agents: Agent[];
  templates: AgentTemplate[];
  conversations: Conversation[];
  worktrees: `wtr_${string}`[];
  profile: User;
  providers: MockProvidersSeed;
  localServers: MockLocalServer[];
}

export const MOCK_PROFILE_ID = 'usr_local';

const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

const INTEGRATION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A full contract agent with the defaults of L10 §2.1; `overrides` win. */
export function newAgent(id: Agent['id'], at: string, overrides: Partial<Agent> = {}): Agent {
  const slug = id.slice(-8).toLowerCase();
  return {
    id,
    rev: 1,
    state: 'active',
    name: 'Agent',
    role: 'Assistant',
    description: '',
    mascot: { seed: slug, shape: 'circle', hue: 'sky', accessory: 'none' },
    mood: 'idle',
    activity: null,
    providerId: null,
    modelId: null,
    credentialId: null,
    modelStatus: 'unknown',
    effort: 'medium',
    fallbackModelId: null,
    fallbackAllowCrossing: false,
    temperature: null,
    maxOutputTokens: null,
    autoCompact: 'auto',
    memoryEnabled: true,
    knowledgeAutoInject: true,
    tools: [],
    disabledSkills: [],
    permissions: {
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
      browserProfile: 'shared',
      externalMemory: 'off',
      externalKnowledge: false,
      externalRuntimeAcks: [],
    },
    storage: {
      limitBytes: null,
      outputDir: `${MOCK_SETTINGS_ENV.homeDir}/Koda/agents/${slug}`,
      restrictToOutputDir: true,
      extraDirs: [],
      usedBytes: null,
      status: null,
    },
    limits: { taskLimit: 1, maxSteps: 50, maxRunMinutes: 30 },
    workingCount: 0,
    contextUsage: null,
    counts: { memory: 0, knowledge: 0, skills: 0, routines: 0, artifacts: 0 },
    createdAt: at,
    updatedAt: at,
    instructions: '',
    instructionsVersion: 1,
    recentActivity: [],
    ...overrides,
  };
}

function fromLegacyAgent(agent: LegacyAgent): Agent {
  const id = fixtureId('agt', agent.id);
  return newAgent(id, agent.createdAt, {
    name: clip(agent.name, 32),
    role: clip(agent.role, 40),
    description: clip(agent.description, 280),
    mascot: { ...agent.mascot, seed: agent.mascot.seed.toLowerCase().replace(/[^a-z0-9-]/g, '-') },
    mood: agent.mood,
    // Fixture providers are served under contract ids too (`fixtureId('prv', 'anthropic')`).
    providerId: agent.providerId ? fixtureId('prv', agent.providerId) : null,
    // Model ids are `<prv_id>:<slug>` (L04 §2.3), as the providers fixtures serve them.
    modelId:
      agent.providerId && agent.modelId ? seededModelId(agent.providerId, agent.modelId) : null,
    effort: agent.effort,
    recentActivity: activityRows(id, agent.id, Date.now()),
    memoryEnabled: agent.memoryEnabled,
    instructions: clip(agent.instructions, 50_000),
    tools: agent.tools
      .filter((grant) => INTEGRATION_ID.test(grant.integrationId))
      .map((grant) => ({
        integrationId: grant.integrationId,
        access: grant.access,
        requiresApproval: grant.requiresApproval,
      })),
    // The fixture's storage settings, so the web demo reads as before; usage stays the extras'.
    storage: {
      limitBytes: agent.storage.limitBytes,
      outputDir: agent.storage.outputDir,
      restrictToOutputDir: agent.storage.restrictToOutputDir,
      extraDirs: agent.storage.extraDirs.map((dir) => ({ ...dir })),
      usedBytes: null,
      status: null,
    },
  });
}

function fromLegacyTemplate(template: LegacyTemplate): AgentTemplate {
  return {
    id: fixtureId('tpl', template.id),
    name: clip(template.name, 48),
    role: clip(template.role, 40),
    description: clip(template.description, 280),
    mascot: template.mascot,
    skills: template.skills,
    skillSnapshots: [],
    savedAt: template.savedAt,
    providerId: template.providerId ? fixtureId('prv', template.providerId) : null,
    modelId:
      template.providerId && template.modelId
        ? seededModelId(template.providerId, template.modelId)
        : null,
    effort: template.effort ?? null,
    instructions: template.instructions ?? null,
    tools: template.tools ?? null,
  };
}

/** A full contract conversation; `overrides` win. */
export function newConversation(
  id: Conversation['id'],
  at: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    kind: 'dm',
    title: '',
    titleSource: 'derived',
    tag: null,
    agentIds: [],
    leadAgentId: null,
    origin: 'user',
    parentConversationId: null,
    hidden: false,
    modelId: null,
    providerConnectionId: null,
    effort: null,
    permissionMode: null,
    autoCompact: 'inherit',
    status: 'active',
    finishedAt: null,
    archivedAt: null,
    pinned: false,
    muted: false,
    queueState: 'open',
    preview: '',
    lastMessageId: null,
    lastMessageAt: null,
    unread: 0,
    rev: 1,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

/** Conversations that a worker of another one has (L19 §5.4). The demo keeps them in the sidebar. */
const WORKER_OF: Record<string, string> = {
  's-tax-rules': 's-eu-promo',
  's-promo-tests': 's-eu-promo',
};

function fromLegacyConversation(conversation: LegacyConversation): Conversation {
  const agentIds = conversation.agentIds.map((id) => fixtureId('agt', id));
  const provider = legacyProviders.find((p) =>
    p.models.some((model) => model.id === conversation.modelId),
  );
  const chosen = provider?.models.find((model) => model.id === conversation.modelId);
  const parent = WORKER_OF[conversation.id];
  return newConversation(fixtureId('cnv', conversation.id), conversation.updatedAt, {
    kind: conversation.kind,
    ...(parent ? { origin: 'worker', parentConversationId: fixtureId('cnv', parent) } : {}),
    ...(conversation.worktreeId ? { worktreeId: fixtureId('wtr', conversation.worktreeId) } : {}),
    ...(provider && chosen
      ? {
          modelId: seededModelId(provider.id, chosen.slug),
          providerConnectionId: fixtureId('prv', provider.id),
        }
      : {}),
    title: clip(conversation.title, 120),
    titleSource: 'user',
    tag: conversation.tag === undefined ? null : clip(conversation.tag, 64),
    agentIds,
    leadAgentId:
      conversation.leadAgentId === undefined
        ? (agentIds[0] ?? null)
        : fixtureId('agt', conversation.leadAgentId),
    pinned: conversation.pinned ?? false,
    preview: clip(conversation.preview, 140),
    lastMessageAt: conversation.updatedAt,
    unread: conversation.unread,
  });
}

/** The fixtures of the legacy mock (`src/mocks`), mapped to contract shapes and ULID ids. */
export function buildSeed(name: MockSeedName): MockSeed {
  const profile: User = {
    id: MOCK_PROFILE_ID,
    name: currentUser.name,
    email: currentUser.email,
    initials: currentUser.initials,
  };
  const providers = buildProvidersSeed(name);
  const localServers = localServersOf(name);
  if (name === 'empty')
    return {
      agents: [],
      templates: [],
      conversations: [],
      worktrees: [],
      profile,
      providers,
      localServers,
    };
  return {
    agents: legacyAgents.map(fromLegacyAgent),
    templates: savedTemplates.map(fromLegacyTemplate),
    conversations: legacyConversations.map(fromLegacyConversation),
    worktrees: legacyRepos.flatMap((repo) =>
      repo.worktrees.map((tree) => fixtureId('wtr', tree.id)),
    ),
    profile,
    providers,
    localServers,
  };
}
