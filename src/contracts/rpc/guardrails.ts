import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  BudgetBasisSchema,
  BudgetIdSchema,
  BudgetSchema,
  BudgetScopeSchema,
  DecisionAuditRowSchema,
  DecisionExplainSchema,
  EgressClassSchema,
  EgressHostSchema,
  EgressScopeSchema,
  EnforcementViewSchema,
  GuardrailLimitsSchema,
  GuardrailRuleSchema,
  GuardrailsStateSchema,
  RuleFieldsSchema,
  RuleIdSchema,
} from '../entities/guardrails';
import { SessionIdSchema } from '../entities/session';
import { idSchema } from '../schemas/ids';
import { CursorSchema, OkSchema, commandInput, commandResult, page } from './common';

/**
 * `guardrails.*` of L09 §3.1–§3.2 (M3). L09 §3.1 is authoritative for access (metadata in
 * `guardrails-meta.ts`). Budgets are extended only by answering a `budget` approval with `extend`
 * (`approvals.answer`); there is no `guardrails.extendRunBudget`.
 */

const AgentId = idSchema('agt');
const IsoTime = z.iso.datetime();
const HostId = z.string().regex(/^hst_[0-9A-HJKMNP-TV-Z]{26}$/);

/** `guardrails.state` — errors: none. */
export const state = oc.input(z.strictObject({})).output(GuardrailsStateSchema);

/** `guardrails.rules` — errors: none. */
export const rules = oc
  .input(
    z.strictObject({
      agentId: AgentId.optional(),
      automationId: z.string().max(64).optional(),
      cursor: CursorSchema.optional(),
    }),
  )
  .output(page(GuardrailRuleSchema, 500));

/** `guardrails.egress` — errors: none. */
export const egress = oc
  .input(
    z.strictObject({
      scope: EgressScopeSchema.optional(),
      scopeId: z.string().max(64).optional(),
      cursor: CursorSchema.optional(),
    }),
  )
  .output(page(EgressHostSchema, 500));

/** `guardrails.budgets` (spend from L21's `Spend` port) — errors: none. */
export const budgets = oc
  .input(z.strictObject({ agentId: AgentId.optional() }))
  .output(z.array(BudgetSchema).max(1_000));

/** `guardrails.enforcement` (L05 §5.9 rows for the agent's runtime) — errors: `agent.not_found`. */
export const enforcement = oc
  .input(
    z.strictObject({
      agentId: AgentId,
      hostId: HostId.optional(),
      sessionId: idSchema('ses').optional(),
    }),
  )
  .output(EnforcementViewSchema);

/** `guardrails.explain` (dry run of `decide`) — errors: `tool.not_found`, `session.not_found`. */
export const explain = oc
  .input(
    z.strictObject({
      sessionId: SessionIdSchema,
      toolName: z.string().min(1).max(128),
      args: z.record(z.string(), z.unknown()),
    }),
  )
  .output(DecisionExplainSchema);

/** `guardrails.audit` (`guardrail_decisions`) — errors: none. */
export const audit = oc
  .input(
    z.strictObject({
      runId: idSchema('run').optional(),
      agentId: AgentId.optional(),
      from: IsoTime.optional(),
      to: IsoTime.optional(),
      cursor: CursorSchema.optional(),
    }),
  )
  .output(page(DecisionAuditRowSchema, 500));

/** `createRule` — errors: `rule.invalid_matcher`, `rule.too_broad`, `rule.limit_reached`, `guardrail.unsandboxed_ack_required`, `vault.locked`. */
export const createRule = oc
  .input(commandInput({ rule: RuleFieldsSchema }))
  .output(commandResult(GuardrailRuleSchema));

/** `updateRule` — errors: as `createRule`, plus `rpc.not_found` for an unknown rule. */
export const updateRule = oc
  .input(commandInput({ ruleId: RuleIdSchema, rule: RuleFieldsSchema.partial() }))
  .output(commandResult(GuardrailRuleSchema));

/** `deleteRule` — errors: `rpc.not_found`. */
export const deleteRule = oc
  .input(commandInput({ ruleId: RuleIdSchema }))
  .output(commandResult(OkSchema));

/** `confirmRule` (a device's pending "Always allow") — errors: `rule.not_pending`. */
export const confirmRule = oc
  .input(commandInput({ ruleId: RuleIdSchema, accept: z.boolean() }))
  .output(commandResult(z.union([GuardrailRuleSchema, OkSchema])));

const EgressHostInput = {
  host: z.string().min(1).max(253),
  class: EgressClassSchema,
  scope: EgressScopeSchema,
  scopeId: z.string().max(64).optional(),
};

/** `addEgressHost` / `removeEgressHost` — errors: `egress.invalid_host`, `egress.limit_reached`. */
export const addEgressHost = oc
  .input(commandInput(EgressHostInput))
  .output(commandResult(OkSchema));
export const removeEgressHost = oc
  .input(commandInput(EgressHostInput))
  .output(commandResult(OkSchema));

/** `setBudget` — errors: `budget.out_of_range`, `vault.locked` (a widening). */
export const setBudget = oc
  .input(
    commandInput({
      scope: BudgetScopeSchema,
      agentId: AgentId.optional(),
      limitMicroUsd: z.number().int().min(1),
      limitTokens: z.number().int().min(1).nullable().optional(),
      basis: BudgetBasisSchema.optional(),
      warnRatio: z.number().min(0.5).max(0.99).optional(),
      enabled: z.boolean().optional(),
    }),
  )
  .output(commandResult(BudgetSchema));

/** `removeBudget` (per-agent rows only) — errors: `budget.not_found`, `budget.seeded`. */
export const removeBudget = oc
  .input(commandInput({ budgetId: BudgetIdSchema }))
  .output(commandResult(OkSchema));

/** `setLimits` (partial `guardrails.limits.*` / `approvalExpiry.*`) — errors: `limit.out_of_range`. */
export const SetLimitsInputSchema = commandInput(GuardrailLimitsSchema.partial().shape);
export const setLimits = oc
  .input(SetLimitsInputSchema)
  .output(commandResult(GuardrailLimitsSchema));

/** `setAllowUnsandboxed` — errors: `guardrail.unsandboxed_ack_required`, `vault.locked`. */
export const SetAllowUnsandboxedInputSchema = commandInput({
  value: z.boolean(),
  acknowledge: z.boolean().optional(),
  hostId: HostId.optional(),
});
export type SetAllowUnsandboxedInput = z.infer<typeof SetAllowUnsandboxedInputSchema>;
export const setAllowUnsandboxed = oc
  .input(SetAllowUnsandboxedInputSchema)
  .output(commandResult(GuardrailsStateSchema));

/** `clearFileTaint` — errors: none. */
export const clearFileTaint = oc
  .input(commandInput({ path: z.string().min(1).max(4_096), hostId: HostId.optional() }))
  .output(commandResult(OkSchema));

/** `engageKillSwitch` — never fails (stored and applied even while the vault is locked). */
export const engageKillSwitch = oc
  .input(commandInput({}))
  .output(commandResult(GuardrailsStateSchema));

/** `releaseKillSwitch` — errors: `vault.locked`. */
export const releaseKillSwitch = oc
  .input(commandInput({ confirm: z.literal(true) }))
  .output(commandResult(GuardrailsStateSchema));

/** `reviewIntegrity` (§5.19; L03 §5.14 "Anchor unreadable") — errors: `vault.locked`. */
export const reviewIntegrity = oc
  .input(
    z.union([
      commandInput({ reviewed: z.literal(true) }),
      commandInput({ confirmAnchor: z.literal(true) }),
    ]),
  )
  .output(commandResult(GuardrailsStateSchema));

export const guardrailsContract = {
  state,
  rules,
  egress,
  budgets,
  enforcement,
  explain,
  audit,
  createRule,
  updateRule,
  deleteRule,
  confirmRule,
  addEgressHost,
  removeEgressHost,
  setBudget,
  removeBudget,
  setLimits,
  setAllowUnsandboxed,
  clearFileTaint,
  engageKillSwitch,
  releaseKillSwitch,
  reviewIntegrity,
};
