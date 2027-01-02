export { useResource, type Resource } from './use-resource';
export { coreClient } from './transport';
export { useCoreInfo, type CoreInfoState } from './use-core-info';

// The data layer of L30 (§3): the only way new code reaches the Core.
export {
  BANNER_DELAY_MS,
  DataLayerProvider,
  SAVED_MS,
  newCommandKey,
  prefetch,
  runCommand,
  seedCache,
  useCommand,
  useConnection,
  useDataLayer,
  usePagedQuery,
  useQuery,
  useReconnectingBanner,
  useStream,
  type CommandUiState,
  type PagedQueryResult,
  type QueryResult,
  type UseQueryOptions,
} from './data/hooks';
export type { CacheView, CommandState, OptimisticPatch, RunCommandOptions } from './data/commands';
export type { ConnectionState, ConnectionView } from './data/connection';
export type { QueryStatus } from './data/entry';
export { DATA_LAYER_KEYS, setCommandFeedback, type CommandFeedback } from './data/feedback';
export { getDataLayer } from './data/runtime';
export type { DataLayer } from './data/data-layer';
export { mediaReadingPatch } from '@koda/contracts/context-data-meta';
export { isId, type Id } from '@koda/contracts/ids';
export { isPullQuery, pullSearchTarget } from '@koda/contracts/lib/pull-query';
export { audioWave } from './audio-wave';
export { useBlobUrl } from './use-blob-url';
export {
  uploadBytes,
  createUpload,
  readBlob,
  parseBlobRef,
  resolveBlobUrl,
  dropBlobUrls,
  pickGrants,
  grantDroppedFiles,
  uploadGrants,
  type ObjectUrl,
  type BlobReference,
  type UploadInput,
  type PendingUpload,
  type TransferOptions,
} from './transfers';
export { itemFrame, type FrameHandler, type StreamFrame } from './data/streams';
export type { CommandPath, InputOf, OutputOf, QueryPath, StreamPath } from './procedures';
export { KODA_TARGET, type KodaTarget } from './target';
export { isLegacyUnavailable, isUnavailable } from './legacy/unavailable';
export {
  importLegacySettings,
  LEGACY_KEYS,
  type LegacyImportOutcome,
} from './legacy/local-storage';
export { coreEntityId, legacyEntityId, legacyRoute } from './legacy/fixture-ids';
// The fuzzy scorer the Core ranks `search.query` with (L25 §5.1, §9), so local results agree.
export {
  fuzzyMatch,
  splitByRanges,
  wordPrefixMatch,
  type MatchRange,
  type TextSegment,
} from '@koda/contracts/lib/fuzzy';
export { migrateSidebarV1, type SidebarV1, type SidebarV2 } from './legacy/sidebar-v1';
export { readAfter, readQuery } from './data/read';
export { setWindowFocus } from './data/window-state';
export { defaultSidebarLayout } from './sidebar-layout';
export { errorCode, errorMessage, errorParams, isValidationError } from './errors';
export { allowRemoteImageOnce, blockedImageHost, hostAllows } from './media';
// Contract shapes the agents screens pass to commands (type-only: nothing enters the bundle).
export type {
  Agent as CoreAgent,
  AgentDraft as CoreAgentDraft,
  AgentTemplate as CoreTemplate,
} from '@koda/contracts/entities/agent';
// Agents, conversations and the profile as the screens' views (L30 §5.3, §5.9 rows 7, 8, 10).
export {
  agentQueryInput,
  loadAgentView,
  loadAgentViews,
  useAgentView,
  useAgentViews,
} from './agents';
export {
  agentPatch,
  coreProviderId,
  toAgentView,
  toCoreForm,
  toTemplateView,
  type AgentView,
  type FormLike,
  type Translate,
} from './views/agents';
export { AGENT_EXTRAS_SERVED, agentExtras, type AgentExtras } from './views/agent-extras';
export {
  CONVERSATIONS_INPUT,
  loadConversationView,
  directChatRoute,
  loadConversationViews,
  toConversationView,
  useConversationViews,
} from './conversations';
// Tasks and their workflow (L30 §5.9 rows 25, 27; L17 §3).
export {
  useLeadAgent,
  useTask,
  useTaskCounts,
  useTaskEvents,
  useTaskList,
  useTaskLists,
  useWorkflow,
} from './tasks';
export {
  coreAssignee,
  coreTaskId,
  toTaskView,
  type ExternalTask,
  type TaskCreateInput,
  type TaskListInput,
  type TaskPatchInput,
  type TaskView,
} from './views/tasks';
export { refetchMounted, usePagedQueries, type PagedPart } from './data/paged-queries';
export { loadProfile, useProfile } from './profile';
// M3 view mappers (L30 §5.3): chat transcript, tool rows, approvals, status and live facts.
export {
  applySessionItem,
  chatPhase,
  emptyTranscript,
  headRun,
  heardInputs,
  hiddenInputs,
  listeningRun,
  queuedRuns,
  toMessageView,
  toSlashCommandView,
  type ChatPhase as TranscriptPhase,
  type Transcript,
} from './views/chat';
export { activityLine, toolCallView } from './views/tools';
export { toolTitle } from './views/tool-title';
export {
  approvalAbout,
  detailRow,
  reasonKey,
  toApprovalCard,
  type ApprovalCardView,
} from './views/approvals';
export { ruleNotice } from './views/rule-text';
export { applyStatusItem, toAgentLiveView, type AgentLiveView } from './views/status';
export type {
  AgentLiveItem,
  StatusSnapshotEntity,
  StatusWatchItem,
} from '@koda/contracts/entities/status';
// Reports, limits and what the machine runs (L21 §3, L22 §3.2).
export type {
  AgentUsageStats,
  ProcessRow,
  ProviderLimits,
  ProviderUsageRow,
  ReportFilter,
  SessionStep,
  SessionUsageRow,
  Usage,
  UsageAlertRule,
  UsageBreakdownRow,
  UsagePoint,
  UsageReport,
} from '@koda/contracts/entities/reports';
export type { SessionStreamItem } from '@koda/contracts/entities/session-events';
export type { MessageEntity } from '@koda/contracts/entities/message';
export type { RunView } from '@koda/contracts/entities/session';
export type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
export type { InboxItem as CoreInboxItem } from '@koda/contracts/entities/inbox';
export { ON_THIS_COMPUTER } from './principal';
export { AGENT_RUN_LIMITS, BRIDGE_LIMITS, CHANNEL_LIMITS, WORKER_LIMITS } from './limits';
// Automations, routines and event sources as the Core sends them (L18 §2, L30 §5.9 row 11).
export type {
  Automation as CoreAutomation,
  AutomationDetail as CoreAutomationDetail,
  AutomationDraft as AutomationDraftInput,
  AutomationPatch as AutomationPatchInput,
  AutomationWebhook,
  HostCopies,
  HostInstall,
  Routine as CoreRoutine,
} from '@koda/contracts/entities/automations';
export type { AutomationRun as CoreAutomationRun } from '@koda/contracts/entities/automation-runs';
export type {
  EventDelivery,
  EventScopeKind,
  HookScheme,
  RoutineTrigger as CoreTrigger,
  TriggerInput,
} from '@koda/contracts/entities/automation-trigger';
export type {
  EventCatalogSource,
  EventSubscription,
  RegisteredSubscription,
} from '@koda/contracts/entities/event-sources';
export type { GuardrailRule } from '@koda/contracts/entities/guardrails';
export type {
  BrowserProfileView as BrowserProfile,
  ComputerSessionView as ComputerSession,
  ComputerStatus,
  PageDialog,
  TakeoverInput,
} from '@koda/contracts/entities/computer';
export type { ComputerActionClass, ComputerEndReason } from '@koda/contracts/views/computer';

// Providers and models (L30 §5.3 row "providers", §5.9 row 18; L04).
export {
  allModels,
  loadModelDefaults,
  loadModelViews,
  loadProviderViews,
  toModelView,
  toProviderView,
  useCatalogue,
  useModelDefaults,
  useModelProfile,
  useModelUsage,
  useModelViews,
  useProviderViews,
  type ModelUsageView,
} from './providers';
export * as providerCommands from './provider-commands';
export type { ConnectionTest, ProviderRole } from './provider-commands';
export {
  submitHostSecrets,
  submitProviderKey,
  submitWebhookSecret,
  type HostSecrets,
  type SecretFormId,
} from './secure-form';
// Remote hosts and remote access (L24, L24b §3).
export type { HostJobProgress } from '@koda/contracts/entities/hosts';
export type {
  ForwardView,
  HostAutonomyInstall,
  HostAutonomyStatus,
  HostDetailView,
  HostEnvEntry,
  HostLinkState,
  HostOwedView,
  HostSandbox,
  HostTestStep,
  HostView,
  HostWindowsCaps,
} from '@koda/contracts/views/hosts';
export type {
  DeviceView,
  PairingProgress,
  RemoteReach,
  RemoteStatus,
} from '@koda/contracts/views/remote';
export { coreModelId, legacyModelId } from './legacy/fixture-ids';
export { roundEffort } from './effort';
// The brand table (zod-free, L04 §5.1): names, seeded order, subscription rules, local probes.
export {
  AGENT_CLI_KINDS,
  agentCli,
  agentCliOf,
  BRANDS,
  isAgentCli,
  LOCAL_DISCOVERY_TARGETS,
  SEEDED_BRANDS,
  supportsSubscription,
  type AgentCliKind,
} from '@koda/contracts/providers/brands';
export {
  addEndpoint,
  connectLocal,
  connectWithKey,
  uniqueLabel,
  type ConnectOutcome,
} from './provider-connect';
export { REVEAL_MS, REVEAL_OFFERED, revealCredentialKey } from './secret-reveal';
export { ON_MOCK_CORE } from './demo';
export { restartJobFailed, storageJobEnd, storageJobSucceeded } from './storage';
export { chatRoute } from '@koda/contracts/security/deep-link';
export { isOpenableExternalUrl } from '@koda/contracts/security/external-url';

export {
  acceptsNativeFile,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_MS,
} from '@koda/contracts/lib/attachment-input';
export {
  canConfirm,
  daysLeft,
  phone,
  phonePush,
  startPhone,
  useAnswerAccess,
  useAnsweredBy,
  usePhone,
  type AnswerAccess,
  type AnsweredBy,
  type PairingView,
  type PhoneView,
  type PushState,
} from './phone';
