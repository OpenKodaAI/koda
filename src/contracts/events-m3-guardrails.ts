import * as z from 'zod';
import { idSchema } from './schemas/id-schema';
import { PrincipalSchema } from './schemas/principal';

/**
 * Domain events of L09 (approvals, rules, taint, egress, limits, budgets, kill switch, integrity)
 * and L25 (`needs_you.changed`) at M3, spread into `M3_EVENT_CATALOGUE` by `events-m3.ts`. Payloads
 * the L-docs leave open are the coordinator's ids-and-enums shapes (RECONCILIATION R114).
 */

const Count = z.number().int().min(0);
const Micro = z.number().int().min(0);
const MessageKey = z.string().min(1).max(200);
const AgentId = idSchema('agt');
const RunId = idSchema('run');
const SessionId = idSchema('ses');
const StepId = idSchema('stp');
const ApprovalId = idSchema('apr');
const RuleId = idSchema('rul');
const BudgetId = idSchema('bud');
const ToolName = z.string().min(1).max(128);
const Table = z.string().min(1).max(64);
const RowRef = z.string().min(1).max(256);

const ApprovalKind = z.enum([
  'tool',
  'instructions.write',
  'egress',
  'limit',
  'budget',
  'memory.write',
  'memory.delete',
  'skill.write',
  'remote_call',
  'outcome_unknown',
]);
const ApprovalOption = z.enum([
  'allow-once',
  'allow-session',
  'always-allow',
  'deny',
  'continue',
  'stop',
  'extend',
  'happened',
  'run_again',
  'skip',
]);
const ResolutionReason = z.enum([
  'answered',
  'expired',
  'superseded',
  'run_stopped',
  'kill_switch',
  'agent_deleted',
  'core_restart',
]);
const BudgetScope = z.enum(['run', 'agent-day', 'workspace-month']);
export const IntegrityAction = z.enum(['reset_to_default', 'removed', 'kept_narrower']);

const RulePayload = z.strictObject({
  ruleId: RuleId,
  agentId: AgentId.nullable(),
  effect: z.enum(['allow', 'ask']),
  source: z.enum(['approval', 'settings', 'automation_editor']),
});
const rule = {
  producer: 'L09 §3.4',
  stored: true,
  audit: false,
  payload: RulePayload,
} as const;

export const M3_GUARDRAIL_EVENTS = {
  'approval.requested': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      approvalId: ApprovalId,
      kind: ApprovalKind,
      runId: RunId.optional(),
      answerableBy: z.enum(['any', 'local-desktop']),
    }),
  },
  'approval.resolved': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      approvalId: ApprovalId,
      kind: ApprovalKind,
      answer: ApprovalOption.nullable(),
      answeredBy: PrincipalSchema.nullable(),
      resolutionReason: ResolutionReason,
    }),
  },
  'approval.expired': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      approvalId: ApprovalId,
      kind: ApprovalKind,
      runId: RunId.optional(),
    }),
  },
  'rule.created': rule,
  'rule.updated': rule,
  'rule.deleted': rule,
  'rule.pending_confirmation': rule,
  'session.tainted': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      sessionId: SessionId,
      state: z.enum(['exposed', 'tainted']),
      source: z.string().min(1).max(64),
    }),
  },
  'egress.blocked': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      /** Host only (no path or query): a URL can carry a secret. */
      host: z.string().min(1).max(253),
      runId: RunId.optional(),
      agentId: AgentId.optional(),
      reason: z.enum(['not_allowed', 'ssrf', 'write_on_fetch_only', 'killed']),
      context: z.literal('browser').optional(),
    }),
  },
  'limit.reached': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      limit: z.string().min(1).max(64),
      runId: RunId.optional(),
      agentId: AgentId.optional(),
    }),
  },
  'budget.warned': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      budgetId: BudgetId,
      periodKey: z.string().min(1).max(96),
      spentMicroUsd: Micro,
    }),
  },
  'budget.exceeded': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      budgetId: BudgetId,
      scope: BudgetScope,
      agentId: AgentId.optional(),
      runId: RunId.optional(),
    }),
  },
  'budget.changed': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({ budgetId: BudgetId, scope: BudgetScope }),
  },
  'guardrails.kill_engaged': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({ by: PrincipalSchema, epoch: Count }),
  },
  'guardrails.kill_released': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({ by: PrincipalSchema, epoch: Count }),
  },
  'guardrails.integrity_failed': {
    producer: 'L09 §3.4',
    stored: true,
    audit: false,
    payload: z.strictObject({
      table: Table,
      rowRef: RowRef,
      cause: z.string().min(1).max(64),
      action: IntegrityAction,
    }),
  },
  'guardrail.denied': {
    producer: 'L09 §3.4',
    stored: true,
    audit: true,
    payload: z.strictObject({
      runId: RunId,
      stepId: StepId.optional(),
      toolName: ToolName,
      reasonCodes: z.array(MessageKey).max(16),
    }),
  },

  // L25 §3.4 (bus only)
  'needs_you.changed': {
    producer: 'L25 §3.4',
    stored: false,
    audit: false,
    payload: z.strictObject({ count: Count }),
  },
} as const;
