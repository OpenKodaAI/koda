/** Status (L22): the status bar snapshot and watch stream. */
export type * from './ports';
export type { Focus, VisibleProject } from './clients';
export { createStatus, type Status, type StatusDeps } from './service';
export {
  STATUS_COALESCE_MS,
  HIDDEN_PATCH_MS,
  MAX_SUBSCRIBERS,
  MAX_PER_PRINCIPAL,
  LOCAL_RESERVED,
} from './service';
export { assembleSnapshot, forPrincipal, type SnapshotSources } from './snapshot';
export { createRunActivity } from './activity';
export { createSampler, BACKGROUND_MS, type Sampler } from './sampler';
export { createSyncStatus, type SyncStatus } from './sync';
