/**
 * `core/secrets` (L03, M1 part): the vault, the secret store and Secure Form, the redactor and its
 * logger hook, the child-environment allow-list, folder trust, path grants, the audit list and the
 * external-URL check, and the row MAC of §5.14 (M3): `COVERED_ROWS`, the write protocol, the anchor,
 * the overlay, the sealing steps and the integrity surface.
 */
export { open as openSealed, seal, type RandomBytes, type Sealed } from './crypto';
export { inspectDrop } from './path-grants';
export { isForbiddenFolder } from './folder-paths';
export { prepareBootSeal } from './row-mac/replacement';
export { createCoveredSanitizer } from './row-mac/sanitizer';
export {
  createSecretsRegistry,
  createSecrets,
  PRIME_AT_UNLOCK,
  type Secrets,
  type SecretsDeps,
} from './create-secrets';
export { parseLoginValue } from './login-value';
export { originAllowed } from './secret-cipher';
export { AGENT_FORM_FIELD, AGENT_FORM_PURPOSE } from './agent-forms';
export { bridgeKeyWrapper } from './bridge-key-wrapper';
export { createEmitter as createSecurityEmitter } from './emit';
export { createRedactor } from './redactor';
export { redactingLogger } from './redacting-logger';
export {
  BASE_ENV,
  CONSUMER_ENV,
  PLATFORM_ENV,
  buildChildEnv,
  inheritedEnvironment,
  gitEnv,
  GIT_HARDENING_ARGS,
  isListedEnvName,
  changesPrograms,
  isNeverPassed,
  type ChildEnvOptions,
  type EnvConsumer,
} from './child-env';
export {
  parseVaultArgs,
  runVaultCommand,
  type VaultCliCommand,
  type VaultCliIo,
} from './vault-cli';
export type { Vault } from './vault';
export {
  createBoundSealer,
  type BoundOpen,
  type BoundSealed,
  type BoundSealer,
} from './bound-seal';
export {
  createCoveredRows,
  canonicalRow,
  derivedSelect,
  keyOf,
  narrowerOf,
  tablesWithMac,
  type CoveredRows,
} from './covered-rows';
export {
  createIntegrityFacade,
  interimStateSource,
  m3CoveredEntries,
  liveCoveredEntries,
  AWAITING_OWNER_SIGNING,
  coveredSettingsFilter,
  type CoveredEntry,
  type CoveredReader,
  type GuardrailsStateSource,
  type IntegrityFacade,
  type IntegrityView,
  type RowMac,
} from './row-mac';
export { SNAPSHOT_MARK } from './snapshot';
export { KEPT_AFTER_MS } from './held';
export type * from './ports';
