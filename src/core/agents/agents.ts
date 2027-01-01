import { createTransfer } from './transfer';
import type { AgentTransfer, AgentTransferDeps } from './transfer-ports';
import type { ChangeFeed, Db, EventStore } from '../db';
import type { Clock, IdGenerator, Logger } from '../kernel';
import type { AgentsContext } from './context';
import { create, validate } from './create';
import { createAccessLoader, createDirectory, createSearchSource } from './directory';
import { discardDraft, getDraft, saveDraft } from './drafts';
import { duplicate } from './duplicate';
import {
  archive,
  recreateOutputDirs,
  remove,
  reorder,
  resumeDeletes,
  transition,
} from './lifecycle';
import { createTeam } from './onboarding';
import type {
  AgentBudgets,
  AgentContent,
  AgentConversations,
  AgentCoveredWrites,
  AgentDirectory,
  AgentFs,
  AgentLiveFactsPort,
  AgentSearchSource,
  AgentSettings,
  AgentsService,
  FolderTrust,
  IntegrationGrants,
  ModelCatalog,
  RunControl,
  SkillsPort,
} from './ports';
import { activity, activityPage, instructionVersions, list } from './queries';
import { STARTERS } from './seeds/starters';
import { createAgentStore } from './store';
import {
  deleteTemplate,
  listTemplates,
  purgeTemplates,
  renameTemplate,
  restoreTemplate,
  saveTemplate,
  valuesFromAgent,
  valuesFromForm,
} from './templates';
import { restoreInstructions, update } from './update';
import { agentOf } from './view';
import { requireAgent } from './context';
import { noLiveFacts } from './defaults';

export interface AgentsDeps extends AgentContent {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  /** The data directory (never an agent folder, §5.5). */
  dataDir: string;
  fs: AgentFs;
  settings: AgentSettings;
  conversations: AgentConversations;
  runs: RunControl;
  budgets: AgentBudgets;
  catalog: ModelCatalog;
  trust: FolderTrust;
  skills: SkillsPort;
  grants: IntegrationGrants;
  /** M (L03 §5.14): signs `perm_mac`; absent in unit tests. */
  covered?: AgentCoveredWrites;
  /** L10 §5.6 live facts for the views (compose: `agents.live`'s own evaluation). */
  live?: AgentLiveFactsPort;
}

export interface Agents {
  attachTransfer(deps: AgentTransferDeps): AgentTransfer;
  service: AgentsService;
  directory: AgentDirectory;
  search: AgentSearchSource;
  /** The `agents.update` stored row for the interceptor's `AccessLoader` (L01 §3.2). */
  accessLoader: ReturnType<typeof createAccessLoader>;
  /** Boot work (§6): finishes interrupted delete cascades, purges expired templates. */
  recover(): Promise<void>;
}

/** Builds the agents module (L10, M1 part). */
export function createAgents(deps: AgentsDeps): Agents {
  const store = createAgentStore(deps.db, deps.covered);
  const ctx: AgentsContext = {
    ...deps,
    store,
    views: {
      store,
      covered: deps.covered,
      catalog: deps.catalog,
      accounting: deps.accounting,
      skills: deps.skills,
      grants: deps.grants,
      live: deps.live ?? noLiveFacts,
      recentActivity: (agentId, limit) => activityPage(ctx, agentId, limit).items,
    },
    folders: { fs: deps.fs, settings: deps.settings, trust: deps.trust, dataDir: deps.dataDir },
  };

  const service: AgentsService = {
    list: (input) => list(ctx, input),
    get: ({ id }) => agentOf(requireAgent(ctx, id), ctx.views),
    activity: (input) => activity(ctx, input),
    instructionVersions: ({ id }) => instructionVersions(ctx, id),
    templates: () => listTemplates(ctx),
    validate: (input) => validate(ctx, input),
    draft: (call) => getDraft(ctx, call),
    saveDraft: (input, call) => saveDraft(ctx, input, call),
    discardDraft: ({ id }, call) => discardDraft(ctx, id, call),
    create: (input, call) => create(ctx, input, call),
    update: (input, call) => update(ctx, input, call),
    restoreInstructions: (input, call) => restoreInstructions(ctx, input, call),
    duplicate: (input, call) => duplicate(ctx, input, call),
    pause: ({ id }, call) => transition(ctx, id, 'pause', call),
    resume: ({ id }, call) => transition(ctx, id, 'resume', call),
    archive: (input, call) => archive(ctx, input, call),
    unarchive: ({ id }, call) => transition(ctx, id, 'unarchive', call),
    delete: (input, call) => remove(ctx, input, call),
    reorder: ({ ids }) => reorder(ctx, ids),
    saveTemplate: (input, call) =>
      saveTemplate(
        ctx,
        input.name,
        'agentId' in input.source
          ? valuesFromAgent(ctx, input.source.agentId)
          : valuesFromForm(input.source.form),
        call.principal,
      ),
    renameTemplate: ({ id, name }) => renameTemplate(ctx, id, name),
    deleteTemplate: ({ id }) => deleteTemplate(ctx, id),
    restoreTemplate: ({ id }) => restoreTemplate(ctx, id),
    starterTeam: () => [...STARTERS],
    createTeam: (input, call) => createTeam(ctx, input, call),
  };

  return {
    attachTransfer(options) {
      return createTransfer({ ...options, agents: ctx, dataDir: deps.dataDir });
    },
    service,
    directory: createDirectory(ctx),
    search: createSearchSource(ctx),
    accessLoader: createAccessLoader(ctx),
    async recover() {
      purgeTemplates(ctx);
      await resumeDeletes(ctx);
      recreateOutputDirs(ctx);
    },
  };
}
