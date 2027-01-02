import type {
  ContractRouterClient,
  InferContractRouterInputs,
  InferContractRouterOutputs,
} from '@orpc/contract';
import type * as z from 'zod';
import { agentImportContract } from './agent-import';
import { compactionContract } from './compaction';
import { browserContract, computerContract } from './computer';
import { cloneOnHost, hostsContract } from './hosts';
import { remoteContract } from './remote';
import { memoryContract } from './memory';
import { skillsContract } from './skills';
import { knowledgeContract } from './knowledge';
import { artifactsContract, framesContract } from './artifacts';
import { uploadsContract, blobsContract, voiceContract, pickGrants, setAvatar } from './uploads';
import { agentsContract, onboardingTeamContract } from './agents';
import { approvalsContract } from './approvals';
import { codeContract } from './code';
import { runtimesContract } from './runtimes';
import { mcpContract } from './mcp';
import { integrationsContract } from './integrations';
import { contextContract } from './context';
import { conversationsContract } from './conversations';
import { guardrailsContract } from './guardrails';
import { agentsLive, liveContract } from './live';
import { mediaContract } from './media';
import { conversationsM3Contract, runsContract } from './runs';
import { sessionsContract } from './sessions';
import { testHooksContract } from './test-hooks';
import { toolsContract } from './tools';
import { providersContract } from './providers';
import * as feed from './feed';
import { conversationSearch, searchContract } from './search';
import { settingsContract } from './settings';
import { storageContract } from './storage';
import { permissions } from './permissions';
import * as system from './system';
import { vaultContract } from './vault';
import { automationsContract } from './automations';
import { channelsContract, workersContract } from './channels';
import { bridgeContract } from './chat-bridge';
import { eventSubscriptionsContract } from './event-subscriptions';
import { notificationsContract } from './notifications';
import { diagnosticsContract, releaseAppContract, updatesContract } from './release';
import { reportsContract, usageReportsContract } from './reports';
import { routinesContract } from './routines';
import { taskSourcesContract } from './task-sources';
import { tasksContract } from './tasks';
import { workflowContract } from './workflow';

/**
 * The Koda RPC contract (L00 §4.3, L01 §3.3): every M1 through M11 procedure at its final path. Contract-first:
 * the Core implements it (`core/api/router.ts`), clients get their types from it. Renderer code
 * imports **types only** from this folder, so Zod never reaches the renderer bundle.
 *
 * Namespaces that modules share are merged here: `app` (L26 + L02's `app.storageStats` + L29),
 * `onboarding` (L26 status/complete + L10 starter team), `agents` (L10 + `agents.live`) and
 * `conversations` (M1 + the M3 `fork`, `switchModel`, `export`). `rpc/meta.ts` holds the metadata of
 * exactly these paths (`rpc/contract.test.ts`).
 */
export const applicationContract = {
  system: {
    ping: system.ping,
    info: system.info,
    hello: system.hello,
    boot: system.boot,
    health: system.health,
    activity: system.activity,
    leaveSafeMode: system.leaveSafeMode,
    permissions,
    v1: system.v1,
  },
  feed: { changes: feed.changes },
  streams: { cancel: feed.cancel, ack: feed.ack },
  ...vaultContract,
  agents: { ...agentsContract, ...agentImportContract, live: agentsLive },
  onboarding: { ...settingsContract.onboarding, ...onboardingTeamContract },
  conversations: { ...conversationsContract.conversations, ...conversationsM3Contract },
  settings: settingsContract.settings,
  profile: { ...settingsContract.profile, setAvatar },
  app: { ...settingsContract.app, ...storageContract.app, ...releaseAppContract, pickGrants },
  ...searchContract,
  search: { ...searchContract.search, ...conversationSearch },
  storage: storageContract.storage,
  jobs: storageContract.jobs,
  providers: providersContract,
  // M3 (L06, L07, L08, L09, L10 live, L21 today, L22, L25 needs-you, L28 test hooks)
  ...sessionsContract,
  ...runsContract,
  ...contextContract,
  code: { ...codeContract, cloneOnHost },
  runtimes: runtimesContract,
  mcp: mcpContract,
  integrations: integrationsContract,
  ...toolsContract,
  guardrails: guardrailsContract,
  approvals: approvalsContract,
  ...liveContract,
  usage: { ...liveContract.usage, ...usageReportsContract },
  reports: reportsContract,
  computer: computerContract,
  browser: browserContract,
  remote: remoteContract,
  hosts: hostsContract,
  ...mediaContract,
  context: compactionContract,
  memory: memoryContract,
  skills: skillsContract,
  knowledge: knowledgeContract,
  artifacts: artifactsContract,
  frames: framesContract,
  uploads: uploadsContract,
  blobs: blobsContract,
  voice: voiceContract,
  // M7 (L17, L18, L19, L25)
  tasks: tasksContract,
  taskSources: taskSourcesContract,
  workflow: workflowContract,
  automations: automationsContract,
  routines: routinesContract,
  eventSubscriptions: eventSubscriptionsContract,
  bridge: bridgeContract,
  channels: channelsContract,
  workers: workersContract,
  notifications: notificationsContract,
  // M11 (L27, L29)
  updates: updatesContract,
  diagnostics: diagnosticsContract,
};

export function contractWithTestHooks() {
  return { ...applicationContract, ...testHooksContract };
}

export const contract = __KODA_TEST_HOOKS__ ? contractWithTestHooks() : applicationContract;
export type KodaContract = ReturnType<typeof contractWithTestHooks>;

/** The typed client every transport produces. */
export type KodaClient = ContractRouterClient<KodaContract>;
/** Input and output types of every procedure, by namespace (`KodaInputs['agents']['create']`). */
export type KodaInputs = InferContractRouterInputs<KodaContract>;
export type KodaOutputs = InferContractRouterOutputs<KodaContract>;

export type SystemInfo = z.infer<typeof system.SystemInfoSchema>;
export type Hello = z.infer<typeof system.HelloSchema>;
export type Boot = z.infer<typeof system.BootSchema>;
export type Health = z.infer<typeof system.HealthSchema>;
export type ChangeFeedItem = z.infer<typeof feed.ChangeFeedItemSchema>;
export type ChangeOp = z.infer<typeof feed.ChangeOpSchema>;
export type FeedFrame = z.infer<typeof feed.FeedFrameSchema>;

export { ChangeFeedItemSchema, FeedFrameSchema } from './feed';
export { BootSchema, HelloSchema, SystemInfoSchema } from './system';
export { capabilities, meta, procedureMeta, type ProcedurePath } from './meta';
