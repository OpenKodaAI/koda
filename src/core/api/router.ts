import type { CodeService } from '../code';
import type { RuntimesService, SubscriptionService } from '../runtimes';
import { codeRoutes, runtimesRoutes, subscriptionRoutes } from './routes/code';
import type {
  AutomationServices,
  ComputerServices,
  HostServices,
  ReleaseServices,
  RemoteService,
  ReportServices,
  TeamServices,
  WorkServices,
} from '@koda/contracts/rpc/connection-service';
import { automationsRoutes } from './routes/automations';
import { computerRoutes } from './routes/computer';
import { hostsRoutes } from './routes/hosts';
import { releaseRoutes } from './routes/release';
import { remoteRoutes } from './routes/remote';
import { reportsRoutes } from './routes/reports';
import { teamRoutes } from './routes/team';
import { workRoutes } from './routes/work';
import type { McpService } from '../mcp';
import type { IntegrationsService } from '../integrations';
import { mcpRoutes } from './routes/mcp';
import { integrationsRoutes } from './routes/integrations';
import { agentsRoutes, type AgentsFacade } from './routes/agents';
import { catalogueRoutes, type CatalogueFacade } from './routes/catalogue';
import { contextRoutes, type ContextFacade } from './routes/context';
import { conversationsRoutes, type ConversationsFacade } from './routes/conversations';
import {
  guardrailsRoutes,
  type GuardrailsPolicyFacade,
  type IntegrityFacade,
  type SandboxFacade,
} from './routes/guardrails';
import type { ContextServices } from './context-services';
import { contextAccounts } from './routes/context-accounts';
import { contextMedia } from './routes/context-media';
import { contextLibraries } from './routes/context-libraries';
import type { SafetyFacade } from './routes/approvals';
import { linksRoutes, type LinksFacade } from './routes/links';
import { mediaRoutes, type MediaFacade } from './routes/media';
import { liveRoutes, needsYouRoutes, type LiveFacade, type NeedsYouFacade } from './routes/live';
import { modelPolicyRoutes, type ModelPolicyFacade } from './routes/model-policy';
import { providersRoutes, type ProvidersFacade } from './routes/providers';
import { testRoutes, v1Routes, type FakeModelFacade, type RecoveryFacade } from './routes/recovery';
import { searchRoutes, type SearchFacade } from './routes/search';
import { secretsRoutes, type SecretsFacade } from './routes/secrets';
import { sessionsRoutes, type SessionsFacade } from './routes/sessions';
import { settingsRoutes, type SettingsFacade } from './routes/settings';
import { createImplementer, createTestImplementer } from './routes/shared';
import { storageRoutes, type StorageFacade } from './routes/storage';
import { systemRoutes, type PermissionsFacade, type SystemFacade } from './routes/system';
import { toolsRoutes, type ToolInputsFacade, type ToolsFacade } from './routes/tools';

/** The module facades; a module that has not landed yet is `undefined` and its routes are stubs. */
export interface ModuleFacades {
  code?: Partial<CodeService> | undefined;
  runtimes?: Partial<RuntimesService> | undefined;
  subscription?: SubscriptionService | undefined;
  contextServices?: ContextServices;
  mcp?: McpService | undefined;
  integrations?: IntegrationsService | undefined;
  secrets: SecretsFacade | undefined;
  storage: StorageFacade | undefined;
  agents: AgentsFacade | undefined;
  settings: SettingsFacade | undefined;
  conversations: ConversationsFacade | undefined;
  search: SearchFacade | undefined;
  /** M2 (breakdown §2.5): three facades merged under the `providers` namespace. */
  catalogue: CatalogueFacade | undefined;
  providers: ProvidersFacade | undefined;
  modelPolicy: ModelPolicyFacade | undefined;
  /** M3 package X (L07): `chat.slashCommands`. Optional so routers built for tests can omit it. */
  context?: ContextFacade | undefined;
  /** M3 package G (L09 policy): optional until compose wires it. */
  guardrails?: GuardrailsPolicyFacade | undefined;
  /** M3 P: `guardrails.setAllowUnsandboxed`; absent until G's `guardrails.state` exists. */
  sandbox?: SandboxFacade;
  /** M3 package A: approvals, budgets, limits, kill switch (`routes/approvals.ts`). */
  safety?: SafetyFacade | undefined;
  /** M3 (U): optional so routers built for M1/M2 tests need not name it. */
  toolInputs?: ToolInputsFacade | undefined;
  /** M3 (T): `tools.*`, `toolCalls.*`, `shellJobs.*`. */
  tools?: ToolsFacade | undefined;
  /** M3 (S): sessions, messages, runs, queue, fork, switchModel, export. */
  sessions?: SessionsFacade | undefined;
  /** M3 (M): `guardrails.reviewIntegrity`. */
  integrity?: IntegrityFacade | undefined;
  /** M3 (L): `agents.live`, `usage.today`, `status.*`. */
  live?: LiveFacade | undefined;
  /** M3 (A, wave 2): `needsYou.list`, `needsYou.count` (R106). */
  needsYou?: NeedsYouFacade | undefined;
  /** M3 (N): `test.fakeModel.*`, test builds with a host-injected fake model only. */
  fakeModel?: FakeModelFacade | undefined;
  /** M3 (V): `system.v1.listRuns` / `stopRuns`, and `test.crash` in test builds. */
  recovery?: RecoveryFacade | undefined;
  /** M3 closing (L03 §3): `media.*`. */
  links?: LinksFacade | undefined;
  media?: MediaFacade | undefined;
  /** M7 (L17, L18, L19 with L25): optional per namespace and per method until each package lands. */
  work?: WorkServices | undefined;
  automations?: AutomationServices | undefined;
  team?: TeamServices | undefined;
  /** M8 (L21, L22): the same rule. */
  reports?: ReportServices | undefined;
  /** M9 (L23): the same rule. */
  computer?: ComputerServices | undefined;
  /** M10 (L24, L24b): the same rule. */
  remote?: RemoteService | undefined;
  hosts?: HostServices | undefined;
  /** M11 (L27, L29): the same rule. */
  release?: ReleaseServices | undefined;
  /** M12 (L26 §5.14): absent in routers built for tests. */
  permissions?: PermissionsFacade | undefined;
}

/** What the router needs from the composed Core: one facade per routes file. */
export interface RouterDeps extends ModuleFacades {
  system: SystemFacade;
}

/**
 * Implements the contract by assembling `routes/<module>.ts` (one per work package, M1 breakdown
 * §2.5). Handlers live in the routes files; this file only merges the namespaces two packages
 * share (`onboarding`, `app`, `providers`, `agents`, `conversations`, `system.v1`).
 *
 * A partial facade can leave a placeholder on a declared route. Only installed handlers
 * belong in the capability list, so discovery has to inspect the assembled router.
 */
export function createRouter(deps: RouterDeps) {
  const os = createImplementer();
  const system = systemRoutes(os, deps.system, deps.permissions);
  const secrets = secretsRoutes(os, deps.secrets);
  const storage = storageRoutes(os, deps.storage);
  const agents = agentsRoutes(os, deps.agents);
  const settings = settingsRoutes(os, deps.settings);
  const conversations = conversationsRoutes(os, deps.conversations);
  const search = searchRoutes(os, deps.search);
  const team = teamRoutes(os, deps.team);
  const reports = reportsRoutes(os, deps.reports);
  const hosts = hostsRoutes(os, deps.hosts);
  const providers = {
    ...subscriptionRoutes(os, deps.subscription),
    ...catalogueRoutes(os, deps.catalogue),
    ...providersRoutes(os, deps.providers),
    ...modelPolicyRoutes(os, deps.modelPolicy),
  };
  const sessions = sessionsRoutes(os, deps.sessions);
  const live = liveRoutes(os, deps.live);
  const recovery = v1Routes(os, deps.recovery);
  const account = contextAccounts(os, deps.contextServices);
  const release = releaseRoutes(os, deps.release);
  const handlers = {
    ...system,
    system: { ...system.system, v1: { ...system.system.v1, ...recovery } },
    ...secrets,
    agents: { ...agents.agents, ...live.agents, ...account.agents },
    onboarding: { ...settings.onboarding, ...agents.onboarding },
    conversations: { ...conversations.conversations, ...sessions.conversations },
    settings: settings.settings,
    profile: { ...settings.profile, ...account.profile },
    app: { ...settings.app, ...storage.app, ...account.app, ...release.app },
    updates: release.updates,
    diagnostics: release.diagnostics,
    ...search,
    ...team,
    search: { ...search.search, ...team.search },
    ...workRoutes(os, deps.work),
    ...automationsRoutes(os, deps.automations),
    storage: storage.storage,
    jobs: storage.jobs,
    providers,
    messages: sessions.messages,
    sessions: sessions.sessions,
    runs: sessions.runs,
    queue: sessions.queue,
    ...contextRoutes(os, deps.context),
    code: { ...codeRoutes(os, deps.code), ...hosts.code },
    hosts: hosts.hosts,
    remote: remoteRoutes(os, deps.remote),
    runtimes: runtimesRoutes(os, deps.runtimes),
    mcp: mcpRoutes(os, deps.mcp, deps.secrets),
    integrations: integrationsRoutes(os, deps.integrations, deps.secrets),
    ...toolsRoutes(os, deps.tools, deps.toolInputs),
    ...guardrailsRoutes(os, deps.guardrails, deps.sandbox, deps.safety, deps.integrity),
    usage: { ...live.usage, ...reports.usage },
    status: { ...live.status, ...reports.status },
    reports: reports.reports,
    ...computerRoutes(os, deps.computer),
    needsYou: needsYouRoutes(os, deps.needsYou),
    ...linksRoutes(os, deps.links),
    ...mediaRoutes(os, deps.media),
    context: account.context,
    ...contextMedia(os, deps.contextServices),
    ...contextLibraries(os, deps.contextServices),
  };
  // oRPC transports discover routes through the implementer's hidden contract, not by
  // iterating the handler object. The test contract and its handlers must agree.
  if (__KODA_TEST_HOOKS__) {
    const test = createTestImplementer();
    return test.router({ ...handlers, ...testRoutes(test, deps.fakeModel, deps.recovery) });
  }
  return os.router(handlers);
}

export type KodaRouter = ReturnType<typeof createRouter>;
