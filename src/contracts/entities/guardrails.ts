import * as z from 'zod';
import { PrincipalSchema } from '../schemas/principal';
import { idSchema } from '../schemas/ids';
import { KeyTextSchema } from '../text';
import { PermissionModeSchema } from './common';
import { RuntimeAckRowsSchema } from './runtime-access';
import { EnforcementRowSchema } from './runtime';
import { ToolClassSchema } from './tool';

/**
 * Guardrails, rules and budgets (L09 §2, §3.1, §4, §5; M3 freeze §2.1). Zod-backed: Core and
 * tests import values; the renderer imports types only. Approvals are in `approval.ts`. No value here carries a secret, an
 * argument value or prose: targets are redacted, details are message keys with params.
 */

const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);
const Micro = z.number().int().min(0);

export const RuleIdSchema = idSchema('rul');
export const BudgetIdSchema = idSchema('bud');
/** The automation or routine that a rule belongs to: one type for reading and writing it. */
const RuleAutomationIdSchema = z.union([idSchema('aut'), idSchema('rtn')]).nullable();

/** L09 §5.1: `plan` < `ask` < `auto-edit` < `full-access`; the effective mode is a min of these. */
export const EffectiveModeSchema = PermissionModeSchema;

/** L09 §4.3: no `session_taint` row means `clean`. */
export const TaintStateSchema = z.enum(['clean', 'exposed', 'tainted']);

/** L09 §5.2 reason codes (message keys `guardrails.reason.<code>`; `flag_*`/`mode_*` are families). */
export const REASON_CODES = [
  'killed',
  'not_exposed',
  'audience',
  'denylisted_path',
  'git_internal',
  'outside_scope',
  'grant_read_only',
  'storage_full',
  'sandbox_unavailable',
  'preauthorised_send',
  'rule_ask',
  'grant_ask_first',
  'sql_write_review',
  'spend',
  'tainted_sensitive',
  'tainted_persistent',
  'protected_record',
  'pin_request',
  'persistent_instructions',
  'sensitive_file',
  'new_recipient',
  'bulk_delete',
  'dangerous_command',
  'unattended_sensitive',
  'tainted_new_url',
  'host_network',
  'grant_borrowed',
  'external_read',
  'rule_allow',
  'session_grant',
  'computer_action',
  'first_use',
  'too_many_approvals',
  'decision_timeout',
] as const;
export const ReasonCodeSchema = z.union([
  z.enum(REASON_CODES),
  z.string().regex(/^flag_[a-z]+$/),
  z.string().regex(/^mode_[a-z-]+$/),
]);

const PathAccessSchema = z.enum(['read', 'write', 'delete']);

/** L09 §5.7.1 matchers. `tool` carries the tool name in the rule's `toolName`. */
export const RuleMatcherSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    program: z.string().min(1).max(256),
    args: z.array(z.string().max(512)).max(32),
    rest: z.enum(['any', 'none']),
  }),
  z.object({
    kind: z.literal('path'),
    glob: z.string().min(1).max(4_096),
    access: PathAccessSchema,
  }),
  z.object({
    kind: z.literal('literal_path'),
    path: z.string().min(1).max(4_096),
    scope: z.enum(['file', 'directory']),
    access: PathAccessSchema,
  }),
  z.object({ kind: z.literal('host'), host: z.string().min(1).max(253) }),
  z.object({
    kind: z.literal('recipient'),
    integrationId: z.string().min(1).max(64),
    accountId: z.string().min(1).max(64),
    target: z.string().min(1).max(512),
  }),
  z.object({ kind: z.literal('tool') }),
]);

export const RuleEffectSchema = z.enum(['allow', 'ask']);
export const RuleStatusSchema = z.enum(['active', 'pending_confirmation', 'invalid']);
export const RuleSourceSchema = z.enum(['approval', 'settings', 'automation_editor']);

/** `RuleView` (L09 §3.1 `guardrails.rules`): matcher plus translated preview params. */
export const GuardrailRuleSchema = z.object({
  id: RuleIdSchema,
  agentId: idSchema('agt').nullable(),
  automationId: RuleAutomationIdSchema,
  effect: RuleEffectSchema,
  matcher: RuleMatcherSchema,
  toolName: z.string().max(128).nullable(),
  appliesUnattended: z.boolean(),
  status: RuleStatusSchema,
  source: RuleSourceSchema,
  enabled: z.boolean(),
  matchCount: Count,
  lastMatchedAt: IsoTime.nullable(),
  createdAt: IsoTime,
  preview: KeyTextSchema,
});

/** Writable fields of `guardrails.createRule` / `updateRule`. */
export const RuleFieldsSchema = z.object({
  agentId: idSchema('agt').nullable().optional(),
  /** Only runs of this automation follow the rule (L09 §5.14). It cannot change later. */
  automationId: RuleAutomationIdSchema.optional(),
  effect: RuleEffectSchema,
  matcher: RuleMatcherSchema,
  toolName: z.string().max(128).nullable().optional(),
  appliesUnattended: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

export const BudgetScopeSchema = z.enum(['run', 'agent-day', 'workspace-month']);
export const BudgetBasisSchema = z.enum(['billable', 'equivalent']);
export const BudgetStateSchema = z.enum(['ok', 'warned', 'exceeded']);

/** `BudgetView` (L09 §3.1 `guardrails.budgets`; spend from L21's `Spend` port). */
export const BudgetSchema = z.object({
  id: BudgetIdSchema,
  scope: BudgetScopeSchema,
  agentId: idSchema('agt').nullable(),
  limitMicroUsd: z.number().int().min(1),
  limitTokens: Count.nullable(),
  basis: BudgetBasisSchema,
  warnRatio: z.number().min(0.5).max(0.99),
  enabled: z.boolean(),
  seeded: z.boolean(),
  spentMicroUsd: Micro.nullable(),
  state: BudgetStateSchema,
});

export const EgressClassSchema = z.enum(['fetch-only', 'write-capable']);
export const EgressScopeSchema = z.enum(['global', 'agent', 'repo']);

export const EgressHostSchema = z.object({
  host: z.string().min(1).max(253),
  class: EgressClassSchema,
  scope: EgressScopeSchema,
  scopeId: z.string().max(64).nullable(),
  source: z.enum(['default', 'user']),
  createdAt: IsoTime,
});

/** L09 §2.5 `guardrails.limits.*` and `guardrails.approvalExpiry.*` (written by `setLimits`). */
export const GuardrailLimitsSchema = z.object({
  attendedMinutes: z.number().int().min(60).max(10_080),
  unattendedMinutes: z.number().int().min(5).max(240),
  remoteCallMinutes: z.number().int().min(1).max(60),
  unattendedWallMinutes: z.number().int().min(1).max(240),
  identicalCalls: z.number().int().min(2).max(10),
  repeatedCallResults: z.number().int().min(1).max(10),
  consecutiveFailures: z.number().int().min(3).max(50),
});

/** A covered row reference (L03 §5.14) shown in the integrity review. */
export const RowRefSchema = z.object({
  table: z.string().min(1).max(64),
  id: z.string().min(1).max(256),
});

export const SandboxStatusSchema = z.enum([
  'active',
  'unavailable',
  'unsandboxed',
  'not_applicable',
]);

/** `guardrails.state` (L09 §3.1, §5.19). */
export const GuardrailsStateSchema = z.object({
  killSwitch: z.object({
    engaged: z.boolean(),
    engagedAt: IsoTime.nullable(),
    engagedBy: PrincipalSchema.nullable(),
  }),
  sandbox: z
    .array(
      z.object({
        /** `local` or a `hst_` id. */
        target: z.string().min(1).max(64),
        status: SandboxStatusSchema,
        reasonKey: z.string().max(200).nullable(),
        allowUnsandboxed: z.boolean(),
        acknowledged: z.boolean(),
      }),
    )
    .max(64),
  limits: GuardrailLimitsSchema,
  integrity: z.object({
    reviewPending: z.boolean(),
    resets: z.array(RowRefSchema.extend({ cause: z.string().max(64) })).max(500),
    anchorUnconfirmed: z.array(RowRefSchema).max(500).nullable(),
  }),
});

/** What can lower the mode that somebody chose (L09 §5.1). */
export const ModeCapSchema = z.enum([
  'unattended',
  'device',
  'external',
  'delegation',
  'origin',
  'agent_verified',
  'runtime',
  'unsandboxed',
  'review_pending',
  'anchor_unconfirmed',
  'vault_locked',
]);

/** `guardrails.enforcement` (L09 §3.1, L05 §5.9, §5.15). */
export const EnforcementViewSchema = z.object({
  agentId: idSchema('agt'),
  runtime: z.string().min(1).max(32),
  target: z.string().min(1).max(64),
  rows: z.array(EnforcementRowSchema).max(13),
  guarantee: z.enum(['full', 'partial', 'minimal', 'none']),
  fullAccess: z.object({
    ackVersion: z.int().positive().optional(),
    uncovered: RuntimeAckRowsSchema.optional(),
    ackRequired: z.boolean(),
    unenforced: z.array(EnforcementRowSchema).max(13),
  }),
  external: z.object({
    ackRequired: z.boolean(),
    unenforced: z.array(EnforcementRowSchema).max(13),
  }),
  /** With a session: the mode of its chat, the one that its next run has, and what lowered it. */
  mode: z
    .object({
      chosen: PermissionModeSchema,
      effective: PermissionModeSchema,
      caps: z.array(ModeCapSchema).max(11),
    })
    .optional(),
});

/** `guardrails.explain` (dry run of `decide`; L09 §3.1). */
export const DecisionExplainSchema = z.object({
  decision: z.enum(['allow', 'ask', 'deny']),
  reasons: z.array(ReasonCodeSchema).max(16),
  ruleId: RuleIdSchema.optional(),
  alwaysOffered: z.boolean(),
  proposedRule: RuleFieldsSchema.optional(),
});

/** One `guardrail_decisions` row (`guardrails.audit`). */
export const DecisionAuditRowSchema = z.object({
  id: z.number().int().min(1),
  at: IsoTime,
  runId: idSchema('run'),
  stepId: idSchema('stp').nullable(),
  agentId: idSchema('agt'),
  principal: PrincipalSchema,
  toolName: z.string().max(128),
  classes: z.array(ToolClassSchema).max(9),
  effectiveMode: EffectiveModeSchema,
  taintState: TaintStateSchema,
  unattended: z.boolean(),
  decision: z.enum(['allow', 'ask', 'deny']),
  reasonCodes: z.array(ReasonCodeSchema).max(16),
  ruleId: RuleIdSchema.nullable(),
  approvalId: idSchema('apr').nullable(),
});

export type EffectiveMode = z.infer<typeof EffectiveModeSchema>;
export type TaintState = z.infer<typeof TaintStateSchema>;
export type ModeCap = z.infer<typeof ModeCapSchema>;
export type ReasonCode = z.infer<typeof ReasonCodeSchema>;
export type RuleMatcher = z.infer<typeof RuleMatcherSchema>;
export type GuardrailRule = z.infer<typeof GuardrailRuleSchema>;
export type RuleFields = z.infer<typeof RuleFieldsSchema>;
export type BudgetScope = z.infer<typeof BudgetScopeSchema>;
export type BudgetBasis = z.infer<typeof BudgetBasisSchema>;
export type BudgetState = z.infer<typeof BudgetStateSchema>;
export type Budget = z.infer<typeof BudgetSchema>;
export type EgressHost = z.infer<typeof EgressHostSchema>;
export type GuardrailLimits = z.infer<typeof GuardrailLimitsSchema>;
export type SandboxStatus = z.infer<typeof SandboxStatusSchema>;
export type GuardrailsState = z.infer<typeof GuardrailsStateSchema>;
export type EnforcementView = z.infer<typeof EnforcementViewSchema>;
export type DecisionExplain = z.infer<typeof DecisionExplainSchema>;
export type DecisionAuditRow = z.infer<typeof DecisionAuditRowSchema>;
