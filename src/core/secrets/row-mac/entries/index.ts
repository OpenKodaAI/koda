import { integrationGrantsEntry } from './integrations';
import { chatModesEntry, postgresEntry, runtimeAcksEntry, runtimeInstallEntry } from './execution';
import type { CoveredEntry } from '../types';
import {
  budgetsEntry,
  egressHostsEntry,
  guardrailRulesEntry,
  guardrailStateEntry,
  unsandboxedTargetsEntry,
} from './guardrails';
import {
  agentsEntry,
  guardrailSettingsEntry,
  modelDefaultsEntry,
  providerCredentialsEntry,
  toolDefinitionsEntry,
} from './others';

export { DEFAULT_EGRESS, SEEDED_BUDGETS } from './guardrails';
export { AGENT_DEFAULTS, narrowerSetting, settingDefault } from './others';

/**
 * Every covered table of the M3 schema except `trusted_folders` (L03's own, registered by
 * `createSecrets`) (L03 §5.14 table, L09 §5.19), registered in compose's
 * step 2 before anything reads a covered row. Integration and execution grants join these in liveCoveredEntries.
 */
export function m3CoveredEntries(
  platform: string,
  defaultDir?: (id: string) => string,
): CoveredEntry[] {
  return [
    guardrailStateEntry,
    guardrailRulesEntry,
    egressHostsEntry,
    budgetsEntry,
    unsandboxedTargetsEntry(platform),
    agentsEntry(defaultDir),
    // Compose binds recovery to this Core's native registry.
    { ...toolDefinitionsEntry },
    guardrailSettingsEntry,
    modelDefaultsEntry,
    providerCredentialsEntry,
  ];
}

/**
 * Every M3 entry is registered in production: each owner signs through `prepareCovered` /
 * `rowMac` (M3 integration: `agents` writers sign `perm_mac`, `settings.set` signs the workspace
 * `guardrails.*` rows, the R102 consents are signed after their write). Kept as an (empty) list so
 * a later owner that cannot sign yet can be held back explicitly.
 */
export const AWAITING_OWNER_SIGNING: ReadonlySet<string> = new Set<string>();

/** Tables with an active writer and a recovery policy in the current schema. */
export function liveCoveredEntries(
  platform: string,
  defaultDir?: (id: string) => string,
): CoveredEntry[] {
  return [
    ...m3CoveredEntries(platform, defaultDir),
    integrationGrantsEntry,
    runtimeAcksEntry,
    runtimeInstallEntry,
    postgresEntry,
    chatModesEntry,
  ].filter((e) => !AWAITING_OWNER_SIGNING.has(e.table));
}
