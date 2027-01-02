/**
 * Guardrails (L09): policy, rules, taint and egress lists (package G); approvals, budgets, the kill
 * switch and loop limits (package A).
 */
export type * from './ports';
export { enforcementView } from './service/views';
export { minMode } from './modes/effective';
export { createGuardrailsPolicy, type GuardrailsPolicy, type GuardrailsPolicyDeps } from './module';
export type { GuardrailsService } from './service/guardrails';
export { scopeOf, type MachineFacts } from './service/policy-context';
export { hostMachine, type HostGround } from './service/host-machine';
export { createRunRules } from './rules/of-run';
export { sweepAutomationRules } from './rules/automation-scope';
export type { RuleStore } from './rules/store';
export type { RuleSource } from './rules/view';
export type { TaintStore } from './taint/store';
export type { EgressStore, EgressInput } from './egress/store';
export type { AuditStore, AuditFilter } from './audit/store';
export type { FirstUseStore } from './audit/first-use';
export {
  builtInDenylist,
  expandDenyEntries,
  type DenyEnv,
  type DenyPlatform,
} from './paths/denylist';
export { checkScope, realpathAll, resolvePath, type ResolveOptions } from './paths/resolve';
export { countEntries } from './paths/count';
export { isGuardedName, isSensitiveFile, SENSITIVE_NAMES } from './paths/patterns';
export type { ScopeRoots } from './paths/scope';
export { parseCommandLine } from './argv/parse';
export { peeled } from './argv/peel';
export type { CommandLine, ShellTarget } from './argv/types';
export { EGRESS_HOSTS_COVERED, GUARDRAIL_RULES_COVERED } from './rules/covered';
export {
  createRunUrls,
  normaliseUrl,
  urlHash,
  type RunUrlSource,
  type RunUrls,
} from './taint/run-urls';

// Package A: approvals, budgets, kill switch and loop limits.
export * from './approvals';
export * from './budgets';
export * from './kill-switch';
export * from './limits';
export {
  bridgeKey,
  deliverMessage,
  externalAccess,
  replyInPlace,
  type ExternalRequest,
  type ReplyFacts,
} from './external';
