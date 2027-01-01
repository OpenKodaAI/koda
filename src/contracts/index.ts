/**
 * The contract between the Koda Core and every client (renderer, remote, other Cores).
 * Imports nothing outside this folder. See docs/spec/logic/L00-overview.md.
 *
 * This barrel carries **types only**. Runtime values live in their own files: zod-free ones
 * (`errors`, `ids`, `meta`, `version`, `desktop-ipc`) may be imported by any process; Zod-backed
 * ones (`rpc`, `schemas`, `host-bridge`) only by the Core, main and tests.
 */
export type * from './views';
export type * from './ids';
export type * from './principal';
export type * from './errors';
export type * from './meta';
export type * from './desktop-ipc';
export type {
  Boot,
  ChangeFeedItem,
  ChangeOp,
  FeedFrame,
  Health,
  Hello,
  KodaClient,
  KodaContract,
  KodaInputs,
  KodaOutputs,
  ProcedurePath,
  SystemInfo,
} from './rpc';

/**
 * Every entity type, under one namespace (`entities.AgentSummary`): several names (`Agent`,
 * `User`, `Conversation`, `PermissionMode`, …) are also UI view types with a different shape.
 */
export type * as entities from './entities';

/** Entity types whose names no view uses, exported directly as well. */
export type {
  AgentDraft,
  AgentPatch,
  AgentSummary,
  AppStorageStats,
  AuditRow,
  Backup,
  ConversationDetail,
  ConversationStatus,
  CreationForm,
  CreationStep,
  EffortLevel,
  ImportReport,
  InboxCounts,
  InspectImportResult,
  InstructionVersion,
  JobSnapshot,
  Landing,
  ModelKind,
  ModelProfile,
  NativeEffort,
  PriceComponents,
  PriceRule,
  ProfileSource,
  Role,
  UsagePurpose,
  OnboardingStatus,
  SearchGroup,
  SearchHit,
  SearchResult,
  SecretMeta,
  SecretRef,
  SecureFormView,
  SettingEntry,
  StepErrors,
  StorageStats,
  TrustedFolder,
  VaultStatus,
  WipeStepResult,
} from './entities';
export type { SettingsAll } from './rpc/settings';
export type { PathGrant } from './schemas/path-grant';
