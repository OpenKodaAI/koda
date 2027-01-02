/**
 * The engine (L06). M1: conversations (`engine/conversations`). M3 (package S): sessions, runs,
 * the log and its projection, the queue and scheduler, streams and checkpoints
 * (`engine/runs/create.ts`). Recovery (V) and the run driver (N) arrive in their packages.
 */
export { autoCompactFromColumn, autoCompactToColumn } from './conversations/rows';
export { createConversations, type ConversationsModule } from './conversations/service';
export type { ConversationsDeps } from './conversations/context';
export { PURGE_AFTER_MS, PURGE_JOB_KIND } from './conversations/status';
export { emptyAgentDirectory, noJobs } from './defaults';
export type * from './ports';
export { chosenMode, type ChosenMode } from './conversations/chosen-mode';
export { CHANNEL_TURN } from './prompts/channel';
export { joinConversation, type JoinInput } from './channels/join';
export type { AskedCall, AskedCalls, Channels, HowItRuns } from './channels';
export { namedThings } from './channels/mentions';
export { handoffOf } from './channels/handoff';
export type { ChannelLimits, ChannelsDeps, ListeningCall } from './channels/ports';
export { createCliEngine, type CliEngine } from './cli';
export { serves as servesTarget } from './cli/authority';
export type * from './cli/ports';
export { bridgeThread } from './sessions/delivery-input';
export { triggerSession } from './sessions/trigger';
export { createEngineRuns, type EngineRuns } from './runs/create';
export {
  localRewindFiles,
  workspaceRewindFiles,
  type LocalRewindDeps,
  type RestoreWorkspace,
  type WorkspaceRewindDeps,
} from './checkpoints/files';
export { activeCodingSession } from './sessions/active-coding';
export { createForgeDispatch } from './sessions/forge';
export { createGitSessions } from './checkpoints/git';
export type { EngineRunsDeps } from './runs/context';
// Package N: the run driver (`engine/runner`), wired by compose at step 9.
export { createCallApprovals, createRunDriver, type CallApprovals } from './runner';
export type { EgressRequest, RunDriver, RunnerPorts, RunnerTitles } from './runner';
// Package V: boot recovery, the run half of the quit drain, `system.v1` runs (`engine/recovery`).
export {
  createBootRecovery,
  createCrash,
  createRehydration,
  createRunsV1,
  drainRuns,
  type BootArgs,
  type OpenCalls,
  type RecoveryReport,
  type Rehydration,
} from './recovery';
export { createHistoryImporter } from './history-import';
export type * from './history-ports';
export type { GivenRun, GivenRuns, HistoryMessage, LogPage } from './given';
export type * from './mirror/ports';
export type { Mirrors } from './mirror';
export { OWN_RUNS_SQL } from './mirror/rows';
