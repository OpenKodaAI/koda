/**
 * The row MAC of L03 §5.14 (package M, M3): registry entries, the write protocol, the anchor, the
 * overlay, the sealing steps, the load-time verification and the integrity surface.
 */
export { createRowMac, MERGE_RETRY_MS, type RowMac, type RowMacDeps } from './engine';
export {
  m3CoveredEntries,
  liveCoveredEntries,
  AWAITING_OWNER_SIGNING,
  AGENT_DEFAULTS,
  DEFAULT_EGRESS,
  SEEDED_BUDGETS,
  settingDefault,
} from './entries';
export type { CoveredReader } from './reader';
export type { IntegrityView, ReviewInput } from './integrity';
export type { CoveredEntry, Row } from './types';
export { SEAL_MARKER_KEY } from './seal';
export { ANCHOR_META_KEY } from './anchor';
export {
  createIntegrityFacade,
  interimStateSource,
  type GuardrailsStateSource,
  type IntegrityFacade,
} from './facade';
export { coveredSettingsFilter } from './settings-filter';
